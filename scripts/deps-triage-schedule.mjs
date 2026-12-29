import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { isScheduleLabel } from './deps-triage-config.mjs';
import { engineEnv } from './deps-triage-engine.mjs';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';
import { acquireProcessLock } from './live-process-lock.mjs';

const execFileAsync = promisify(execFile);
const digest = value => createHash('sha256').update(value).digest('hex');
const week = 7 * 86400_000;
const ownRoot = fileURLToPath(new URL('../', import.meta.url));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const recovery = 'Run pnpm run deps:triage -- schedule probe. For authentication, run claude auth login, choose the configured Max account, and repeat the probe. The launcher strips the token from claude setup-token. Keep the schedule uninstalled if launchd still cannot authenticate.';

function xml(value) {
  const text = String(value);
  if (/[\x00-\x1f\x7f]/u.test(text)) throw Error('Invalid control character in LaunchAgent settings');
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
}

export function renderPlist({ label, root, path, token, args, stdout, stderr, hour, minute, probe = false }) {
  const string = value => '<string>' + xml(value) + '</string>';
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', '<dict>',
    '  <key>Label</key>' + string(label),
    '  <key>ProgramArguments</key>', '  <array>', ...args.map(arg => '    ' + string(arg)), '  </array>',
    '  <key>WorkingDirectory</key>' + string(root),
    '  <key>EnvironmentVariables</key>', '  <dict>',
    '    <key>PATH</key>' + string(path),
    '    <key>SUTURA_DEPS_JOB_ID</key>' + string(token), '  </dict>',
    '  <key>Umask</key><integer>63</integer>',
  ];
  if (stdout) lines.push('  <key>StandardOutPath</key>' + string(stdout), '  <key>StandardErrorPath</key>' + string(stderr));
  if (probe) lines.push('  <key>RunAtLoad</key><true/>');
  else lines.push('  <key>StartCalendarInterval</key>', '  <dict>',
    '    <key>Hour</key><integer>' + hour + '</integer>', '    <key>Minute</key><integer>' + minute + '</integer>', '  </dict>');
  return [...lines, '</dict>', '</plist>', ''].join('\n');
}

async function statOrNull(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function privateJson(path) {
  const st = await statOrNull(path);
  if (!st) return null;
  if (!st.isFile() || (st.mode & 0o077n)) throw Error(path + ' must be a private regular file');
  return JSON.parse(await readFile(path,'utf8'));
}

export async function hasActiveScheduleReceipt(stateDir) {
  const receipt = await privateJson(join(stateDir,'schedule.json'));
  return Boolean(receipt && receipt.state !== 'removed');
}

function settings({ root, stateDir, config, uid = process.getuid(), home = homedir(), node = process.execPath,
  agentsDir = join(home,'Library','LaunchAgents'), logsDir = join(home,'Library','Logs'), now = () => new Date(),
  exec = execFileAsync, probeTimeoutMs = 180_000, pollMs = 500 }) {
  const { label = 'dev.sutura.deps-triage', hour = 9, minute = 0 } = config.schedule ?? {};
  if (!isScheduleLabel(label) || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59) throw Error('Invalid schedule label or daily time');
  if (![root,stateDir,agentsDir,logsDir,node].every(isAbsolute) || !Number.isSafeInteger(uid) || uid < 0) throw Error('Expected absolute schedule paths and a user ID');
  const bin = config.engine.bin;
  const path = [...new Set([dirname(node), ...(isAbsolute(bin) ? [dirname(bin)] : []), join(home,'.local','bin'), join(home,'.docker','bin'),
    '/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'])].join(':');
  const spec = { root:resolve(root), stateDir:resolve(stateDir), agentsDir, logsDir, node, uid, label, hour, minute, bin, path };
  return { ...spec, fingerprint:digest(JSON.stringify(spec)), exec, now, pollMs, probeTimeoutMs, domain:'gui/' + uid,
    scheduleReceipt:join(stateDir,'schedule.json'), probeReceipt:join(stateDir,'schedule-probe-pending.json'), proof:join(stateDir,'schedule-probe.json') };
}

function plistPath(s, receipt) {
  if (!uuid.test(receipt.token) || typeof receipt.label !== 'string' || receipt.uid !== s.uid || receipt.root !== s.root) throw Error('Schedule receipt owner mismatch');
  if (receipt.kind === 'probe') {
    const suffix = '.probe.' + receipt.token;
    if (!receipt.label.endsWith(suffix) || !isScheduleLabel(receipt.label.slice(0, -suffix.length))) throw Error('Invalid probe receipt label');
    return join(s.stateDir,'schedule-probes',receipt.token,'job.plist');
  }
  if (receipt.kind === 'daily' && isScheduleLabel(receipt.label)) return join(s.agentsDir,receipt.label + '.plist');
  throw Error('Invalid schedule receipt kind');
}

async function inspectJob(s, label) {
  let text;
  try { text = (await s.exec('/bin/launchctl',['print',s.domain + '/' + label],{ timeout:10_000 })).stdout; }
  catch (error) {
    if (error.code === 113 && (error.stderr ?? '').includes('Could not find service "' + label + '"')) return { loaded:false };
    throw error;
  }
  // print may include unrelated inherited environment values. Retain only the ownership and state fields.
  const field = key => text.match(new RegExp('^\\s*' + key + ' = (.+?)\\s*$','m'))?.[1];
  return { loaded:true, path:field('path'), state:field('state'), pid:field('pid'),
    token:text.match(/^\s*SUTURA_DEPS_JOB_ID => (\S+)\s*$/m)?.[1] };
}

function expectOwner(job, path, receipt) {
  if (job.loaded && (job.path !== path || job.token !== receipt.token)) throw Error('LaunchAgent ownership mismatch for ' + receipt.label);
}

async function matchingFile(path, receipt) {
  const info = await statOrNull(path);
  if (!info) return false;
  const identity = info.dev + ':' + info.ino;
  if (!info.isFile() || !receipt.fileId || identity !== receipt.fileId || digest(await readFile(path)) !== receipt.hash) throw Error('LaunchAgent file identity changed: ' + path);
  return true;
}

async function publish(s, file, receipt, plist) {
  const path = plistPath(s,receipt);
  if (await statOrNull(path) || (await inspectJob(s,receipt.label)).loaded) throw Error('An unowned LaunchAgent file or job already exists: ' + receipt.label);
  const tmp = join(dirname(path),'.' + receipt.token + '.plist');
  const handle = await open(tmp,'wx',0o600);
  try {
    await handle.writeFile(plist);
    await handle.chmod(receipt.kind === 'probe' ? 0o600 : 0o644);
    await handle.sync();
    const st = await handle.stat({bigint:true});
    Object.assign(receipt,{hash:digest(plist),fileId:st.dev + ':' + st.ino,state:'prepared'});
    await writePrivateAtomic(file,receipt);
    try { await link(tmp,path); } // This cannot replace an existing destination.
    catch (error) {
      await writePrivateAtomic(file,{...receipt,state:'removed',reason:'File publication did not complete'});
      throw error;
    }
  } finally { await handle.close(); await unlink(tmp); }
}

async function bootstrap(s, receipt) {
  const path = plistPath(s,receipt);
  if (!await matchingFile(path,receipt)) throw Error('Owned LaunchAgent file missing');
  if ((await inspectJob(s,receipt.label)).loaded) throw Error('LaunchAgent label is already loaded');
  await s.exec('/bin/launchctl',['bootstrap',s.domain,path],{timeout:20_000});
  const deadline = performance.now() + 3000;
  do {
    const job = await inspectJob(s,receipt.label);
    if (job.loaded) {
      expectOwner(job,path,receipt);
      return { loaded:true, label:receipt.label, path:job.path, state:job.state };
    }
    await sleep(100);
  } while (performance.now() < deadline);
  throw Error('Bootstrap returned without loading ' + receipt.label);
}

async function release(s, file, receipt) {
  const path = plistPath(s,receipt);
  await matchingFile(path,receipt);
  const job = await inspectJob(s,receipt.label);
  expectOwner(job,path,receipt);
  if (job.loaded) {
    if (receipt.kind === 'daily' && job.pid) throw Error('Scheduled pass is active under PID ' + job.pid + '; retry uninstall after it finishes');
    await s.exec('/bin/launchctl',['bootout',s.domain + '/' + receipt.label],{timeout:20_000});
    const deadline = performance.now() + 5000;
    for (;;) {
      const current = await inspectJob(s,receipt.label);
      if (!current.loaded) break;
      expectOwner(current,path,receipt);
      if (performance.now() >= deadline) throw Error('LaunchAgent is still loaded: ' + receipt.label);
      await sleep(100);
    }
  }
  if (await matchingFile(path,receipt)) await unlink(path);
  const temp = join(dirname(path),'.' + receipt.token + '.plist');
  if (await matchingFile(temp,receipt)) await unlink(temp);
  await writePrivateAtomic(file,{...receipt,state:'removed',removedAt:s.now().toISOString()});
}

async function daily(s, action) {
  const receipt = await privateJson(s.scheduleReceipt);
  const active = receipt && receipt.state !== 'removed';
  const label = active ? receipt.label : s.label;
  const path = active ? plistPath(s,receipt) : join(s.agentsDir,label + '.plist');
  const job = await inspectJob(s,label);
  if (action === 'status') {
    const present = active ? await matchingFile(path,receipt) : !!await statOrNull(path);
    if (active) expectOwner(job,path,receipt);
    const issues = [];
    if (active && !present) issues.push('Owned plist is missing');
    if (active && !job.loaded) issues.push('Owned job is not loaded');
    if (!active && (present || job.loaded)) issues.push('Existing LaunchAgent has no ownership receipt');
    return { ok:issues.length === 0, ...(issues.length ? {reason:issues.join('. ')} : {}), label, loaded:job.loaded, state:job.state ?? 'not loaded', path,
      owned:!!active, plistPresent:present, stdout:receipt?.stdout, stderr:receipt?.stderr };
  }
  if (action === 'uninstall') {
    if (!active && (job.loaded || await statOrNull(path))) throw Error('No ownership receipt for existing LaunchAgent ' + label);
    if (active) await release(s,s.scheduleReceipt,receipt);
    return { ok:true, loaded:false, label, retainedLogs:active ? [receipt.stdout,receipt.stderr] : [] };
  }
  if (active && receipt.fingerprint !== s.fingerprint) throw Error('Installed schedule settings differ. Uninstall the recorded job before replacing it.');
  if (active && job.loaded) {
    expectOwner(job,path,receipt);
    if (!await matchingFile(path,receipt)) throw Error('Loaded schedule is missing its owned plist');
    return {ok:true,loaded:true,label,path};
  }
  const proof = await privateJson(s.proof);
  const age = s.now().getTime() - Date.parse(proof?.checkedAt ?? '');
  if (!proof?.ok || proof.fingerprint !== s.fingerprint || !Number.isFinite(age) || age < 0 || age >= week) throw Error(recovery);
  if (!(await statOrNull(join(s.root,'.git')))?.isDirectory()) throw Error('Install the schedule from the stable primary checkout after local integration.');
  await mkdir(s.agentsDir,{recursive:true});
  await mkdir(s.logsDir,{recursive:true});
  const token = randomUUID();
  const next = active ? receipt : { kind:'daily', token, uid:s.uid, root:s.root, label, fingerprint:s.fingerprint,
    stdout:join(s.logsDir,label + '-' + token + '.out.log'), stderr:join(s.logsDir,label + '-' + token + '.err.log') };
  if (!active) {
    if (await statOrNull(next.stdout) || await statOrNull(next.stderr)) throw Error('Schedule log path already exists');
    await publish(s,s.scheduleReceipt,next,renderPlist({...s,...next,args:[s.node,join(s.root,'scripts','deps-triage.mjs'),'run','--all','--pilot']}));
  }
  try {
    const launchd = await bootstrap(s,next);
    await writePrivateAtomic(s.scheduleReceipt,{...next,state:'loaded',installedAt:s.now().toISOString(),launchd});
  } catch (error) {
    try { await release(s,s.scheduleReceipt,next); }
    catch (cleanup) { throw new AggregateError([error,cleanup],error.message + '; schedule retained: ' + cleanup.message); }
    throw error;
  }
  return {ok:true,loaded:true,label,path};
}

export async function probeChild(requestPath, { root = ownRoot, stateDir = join(root,'.sutura','deps-triage'),
  token = process.env.SUTURA_DEPS_JOB_ID, now = () => new Date(), exec = execFileAsync, env = process.env } = {}) {
  const dir = join(stateDir,'schedule-probes',String(token));
  if (!uuid.test(token) || resolve(requestPath) !== join(dir,'request.json') || await realpath(requestPath) !== join(await realpath(stateDir),'schedule-probes',token,'request.json')) throw Error('Invalid launchd probe request');
  const req = await privateJson(requestPath);
  if (!req || req.token !== token || req.root !== resolve(root) || !Number.isFinite(Date.parse(req.expiresAt)) || now().getTime() > Date.parse(req.expiresAt)) throw Error('Probe request expired or belongs to another job');
  const claim = await open(join(dir,'started'),'wx',0o600); // One invocation can consume this authorized probe.
  await claim.close();
  const options = { cwd:dir, env:engineEnv(env), timeout:15_000, maxBuffer:512*1024, killSignal:'SIGKILL' };
  let result;
  try {
    const auth = JSON.parse((await exec(req.bin,['auth','status','--json'],options)).stdout);
    if (auth.loggedIn !== true || auth.authMethod !== 'claude.ai' || auth.subscriptionType !== 'max') throw Error('Expected Claude Max subscription login');
    const args = ['-p','--restricted','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
      '--setting-sources','','--settings','{"disableClaudeAiConnectors":true}','--disable-slash-commands','--permission-mode','dontAsk',
      '--no-session-persistence','--model','haiku','--max-budget-usd','0.25','--max-turns','1','--output-format','json','--','Reply with OK.'];
    let stdout, code = 0;
    try { stdout = (await exec(req.bin,args,{...options,timeout:90_000})).stdout; }
    catch (error) { code = Number.isInteger(error.code) ? error.code : 1; stdout = error.stdout; }
    const raw = JSON.parse(stdout || '{}');
    result = { ok:code === 0 && raw.type === 'result' && raw.subtype === 'success' && raw.is_error === false && /^ok[.!]?$/i.test(String(raw.result).trim()) && Number.isFinite(raw.total_cost_usd) && raw.total_cost_usd >= 0 && raw.total_cost_usd <= 0.25,
      code, subtype:typeof raw.subtype === 'string' ? raw.subtype : 'unavailable', costUsd:raw.total_cost_usd ?? null };
  } catch { result = {ok:false,code:1,subtype:'authentication-or-engine-unavailable',costUsd:null}; }
  await writePrivateAtomic(join(dir,'result.json'),{...result,token});
  return result;
}

async function probe(s) {
  const token = randomUUID();
  const receipt = { kind:'probe', token, uid:s.uid, root:s.root, label:s.label + '.probe.' + token, fingerprint:s.fingerprint };
  const path = plistPath(s,receipt);
  const dir = dirname(path);
  const request = join(dir,'request.json');
  await mkdir(dirname(dir),{recursive:true,mode:0o700});
  await mkdir(dir,{mode:0o700});
  await writePrivateAtomic(s.proof,{ok:false,checkedAt:s.now().toISOString(),fingerprint:s.fingerprint,subtype:'pending'});
  await writePrivateAtomic(request,{token,root:s.root,bin:s.bin,expiresAt:new Date(s.now().getTime()+s.probeTimeoutMs).toISOString()});
  const args = [s.node,join(s.root,'scripts','deps-triage-schedule.mjs'),'--probe-child',request];
  await publish(s,s.probeReceipt,receipt,renderPlist({...s,...receipt,root:dir,args,probe:true}));
  let result;
  try {
    await bootstrap(s,receipt);
    const deadline = performance.now() + s.probeTimeoutMs;
    do {
      result = await privateJson(join(dir,'result.json'));
      if (result) break;
      await sleep(s.pollMs);
    } while (performance.now() < deadline);
    if (!result || result.token !== token) result = {ok:false,code:null,subtype:'timeout-or-missing-result',costUsd:null};
  } finally { await release(s,s.probeReceipt,receipt); }
  const proof = {...result,label:receipt.label,checkedAt:s.now().toISOString(),fingerprint:s.fingerprint};
  await writePrivateAtomic(s.proof,proof);
  return proof.ok ? proof : {...proof,recovery};
}

export async function scheduleCommand(action, options) {
  if (!['status','probe','install','uninstall'].includes(action)) throw Error('Expected schedule status, probe, install, or uninstall');
  if ((options.platform ?? process.platform) !== 'darwin') throw Error('LaunchAgent schedules require macOS');
  const s = settings(options);
  if (action === 'status') return daily(s, action);
  const unlock = await acquireProcessLock(join(s.stateDir,'schedule.lock'));
  try {
    const pending = await privateJson(s.probeReceipt);
    if (pending && pending.state !== 'removed') await release(s,s.probeReceipt,pending);
    return action === 'probe' ? await probe(s) : await daily(s,action);
  } finally { await unlock(); }
}

const notifications = 'on run argv\n display notification (item 2 of argv) with title (item 1 of argv)\nend run';
export async function notifyPass({ title, message }, { exec = execFileAsync, platform = process.platform } = {}) {
  if (platform !== 'darwin') return {ok:false,reason:'macOS notifications unavailable'};
  try {
    await exec('/usr/bin/osascript',['-e',notifications,'--',title,message],{timeout:5000,maxBuffer:4096});
    return {ok:true};
  } catch { return {ok:false,reason:'Notification delivery unavailable'}; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== '--probe-child' || process.argv.length !== 4) throw Error('Expected a launchd probe request');
    process.exitCode = (await probeChild(process.argv[3])).ok ? 0 : 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
