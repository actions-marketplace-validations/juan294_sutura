import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { constants } from 'node:fs';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

const exec = promisify(execFile);
const ordinaryOutcome = {
  type: 'object', additionalProperties: false, required: ['key', 'outcome', 'reason', 'commits'],
  properties: {
    key: { type: 'string' }, reason: { type: 'string' },
    outcome: { enum: ['applied', 'applied-with-fix', 'dropped'] },
    commits: { type: 'array', items: { type: 'string' } },
  },
};
const declinedOutcome = {
  ...ordinaryOutcome, required: [...ordinaryOutcome.required, 'citedPath'],
  properties: { ...ordinaryOutcome.properties, outcome: { enum: ['declined'] }, citedPath: { type: 'string' } },
};

function updateSchema(runClass) {
  const items = runClass === 'major' ? { anyOf: [ordinaryOutcome, declinedOutcome] } : ordinaryOutcome;
  return { type: 'object', additionalProperties: false, required: ['updates', 'notes'],
    properties: { notes: { type: 'string' }, updates: { type: 'array', items } } };
}

export function engineEnv(source = process.env) {
  const env = {};
  for (const key of ['PATH','HOME','USER','LANG','TMPDIR','SHELL','TERM']) if (source[key]) env[key] = source[key];
  return { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
}

export function buildPrompt(updates, runClass = 'routine') {
  const instructions = [
    'Work only inside the assigned disposable worker using triage.exec. Read the repository AGENTS.md, CLAUDE.md and applicable rules there. Work on its current branch. In the installed triage procedure, “Existing PRs are read-only inputs.” “Do not push to the Dependabot branch or request a hosted rebase.” “Keep PR comments, closing and external issue creation pending authorization”.',
    'Apply each listed update using the repository package manager. Fix breakage caused by the updates and commit locally. Preserve test and policy strength. Drop an update you cannot fix, revert its changes, and give the reason. Return one outcome per input key and the full commit IDs. Publication and contacting GitHub are prohibited. The private worker can read public npm metadata and tarballs via its configured local registry.',
    'The controller runs the full gates independently after you commit. Use targeted, bounded checks during editing and leave full validation suites to the controller. Check the existing lockfile version before considering an update done. For an existing GitHub Action SHA pin use the supplied targetSha, preserving the pin style.',
  ];
  if (runClass === 'major') {
    instructions.push(
      'Review the dependency policy and decision records before editing. If a recorded decision holds this dependency on its current major, leave the checkout unchanged. Return declined with an empty commits array, a reason explaining how the decision applies, and the repository-relative citedPath to the existing policy file.',
      'Read the migration notes or changelog supplied locally with the installed package. Scope the migration to the changes this one major update requires. The owner will review the candidate.',
    );
  }
  return [...instructions, JSON.stringify(updates)].join('\n\n');
}

export function engineArgs({config,cap,bridge,prompt,runClass = 'routine'}) {
  return ['-p','--restricted','--tools','StructuredOutput','--strict-mcp-config','--mcp-config',JSON.stringify({mcpServers:{triage:bridge}}),
    '--setting-sources','','--settings','{"disableClaudeAiConnectors":true}','--disable-slash-commands','--permission-mode','dontAsk','--allowedTools','mcp__triage__exec,StructuredOutput',
    '--no-session-persistence','--max-budget-usd',String(cap),'--max-turns',String(config.maxTurns),
    ...(config.model ? ['--model',config.model] : []),'--json-schema',JSON.stringify(updateSchema(runClass)),'--output-format','json','--',prompt];
}

export function interpretEngine(raw, code, hasCommits) {
  if (!raw || typeof raw !== 'object') return {state:'failed(engine-output)'};
  const reason = raw.errors?.join('\n') || raw.result || raw.subtype;
  if (['error_max_budget_usd','error_max_turns'].includes(raw.subtype)) return {state:'failed(budget)',reason};
  const status = raw.api_error_status;
  if (status === 429 || (Number.isInteger(status) && status >= 500 && status < 600)) {
    return {state:'failed(engine-output)',reason:'Engine service returned HTTP ' + status,attemptChargeable:false};
  }
  if (raw.api_error_status === 401 || (raw.is_error && /not logged in|authentication failed|invalid authentication/i.test(reason))) return {state:'blocked(engine-auth)',reason};
  if (raw.permission_denials?.length && !hasCommits) return {state:'failed(permission-denied)',reason:'A tool was denied. Inspect the recorded permission_denials.'};
  if (code !== 0 || raw.is_error !== false || raw.subtype !== 'success') return {state:'failed(engine-output)',reason};
  if (!Array.isArray(raw.structured_output?.updates) || typeof raw.structured_output.notes !== 'string') return {state:'failed(incomplete)',reason:'Missing structured update outcomes'};
  return {outcomes:raw.structured_output.updates,notes:raw.structured_output.notes};
}

const execTool = {name:'exec',description:'Execute an argv array in the assigned isolated repository. Use shell commands inside that worker when needed.',
  inputSchema:{type:'object',additionalProperties:false,required:['argv'],properties:{argv:{type:'array',minItems:1,items:{type:'string'}}}}};

export async function workerRequest(request, execute, timeoutMs = 120_000) {
  const {id,method,params} = request;
  if (id === undefined) return null;
  let result;
  if (method === 'initialize') {
    const versions = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
    result = {protocolVersion:versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],capabilities:{tools:{}},serverInfo:{name:'triage',version:'1'}};
  } else if (method === 'tools/list') result = {tools:[execTool]};
  else if (method === 'ping') result = {};
  else if (method === 'tools/call') {
    const argv = params?.arguments?.argv;
    if (params.name !== 'exec' || !Array.isArray(argv) || !argv.length || argv.length > 512 || argv.some(a => typeof a !== 'string' || a.includes('\0')) || Object.keys(params.arguments).length !== 1)
      return {jsonrpc:'2.0',id,error:{code:-32602,message:'Supply only an argv array for exec.'}};
    try {
      const r = await execute(argv,{cwd:'/work/repo',timeoutMs});
      const output = {exit:r.code,stdout:r.stdout.slice(-60000),stderr:r.stderr.slice(-8000)};
      if (r.timedOut) {
        output.timedOut = true;
        output.stderr += '\nWorker command timed out. The worker has been stopped. Return your result.';
      }
      result = {isError:r.code !== 0 || r.timedOut === true,content:[{type:'text',text:JSON.stringify(output)}]};
    } catch (e) { result = {isError:true,content:[{type:'text',text:e.message}]}; }
  } else return {jsonrpc:'2.0',id,error:{code:-32601,message:'Method unavailable'}};
  return {jsonrpc:'2.0',id,result};
}

const relay = "const c=require('node:net').connect(process.argv[1]);process.stdin.pipe(c).pipe(process.stdout);c.on('error',()=>process.exit(1));";
async function withBridge(execute, timeoutMs, callback) {
  const dir = await mkdtemp(join(tmpdir(),'sutura-model-'));
  // Keep the socket name below the Darwin sockaddr_un length limit.
  const path = join(dir,'s');
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    void (async () => {
      for await (const line of createInterface({input:socket})) {
        if (line.length > 262144) throw new Error('Oversized tool request');
        const response = await workerRequest(JSON.parse(line),execute,timeoutMs);
        if (response) socket.write(JSON.stringify(response) + '\n');
      }
    })().catch(() => socket.destroy());
  });
  try {
    await new Promise((ok,fail) => {server.once('error',fail);server.listen(path,ok);});
    return await callback(dir,{command:process.execPath,args:['-e',relay,path],timeout:timeoutMs+15_000});
  } finally {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  }
}

export async function claudeExecutable(bin,path = process.env.PATH ?? '') {
  for (const dir of path.split(delimiter).filter(isAbsolute)) {
    const candidate = join(dir,'claude');
    try {
      await access(candidate,constants.X_OK);
      if (!(await stat(candidate)).isFile()) continue;
      const canonical = await realpath(candidate);
      return bin === 'claude' || (isAbsolute(bin) && await realpath(bin) === canonical) ? canonical : null;
    } catch (error) {
      if (!['ENOENT','EACCES','ENOTDIR'].includes(error.code)) throw error;
    }
  }
  return null;
}

export async function runEngine({config,cap,updates,worker,runDir,onStart,toolTimeoutMs = 120_000,runClass = 'routine'}) {
  const prompt = buildPrompt(updates,runClass);
  await writeFile(join(runDir,'prompt.md'),prompt,{mode:0o600});
  return withBridge(worker.execute,toolTimeoutMs,async (cwd,bridge) => {
    const env = {...engineEnv(),CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS:'0',MCP_TOOL_TIMEOUT:String(toolTimeoutMs+15_000)};
    const executable = await claudeExecutable(config.bin,env.PATH);
    const bin = executable ?? config.bin;
    const status = await exec(bin,['auth','status','--json'],{cwd,env,timeout:15_000});
    const account = JSON.parse(status.stdout);
    if (account.loggedIn !== true || account.authMethod !== 'claude.ai' || account.subscriptionType !== 'max') {
      return {code:1,raw:{subtype:'authentication_error',is_error:true,api_error_status:401,errors:['Claude Max login required'],total_cost_usd:0}};
    }
    const auth = {loggedIn:true,authMethod:'claude.ai',subscriptionType:'max',executable};
    await writePrivateAtomic(join(runDir,'engine-auth.json'),auth);
    const child = spawn(bin,engineArgs({config,cap,bridge,prompt,runClass}),{cwd,env,stdio:['ignore','pipe','pipe'],timeout:Math.max(60*60_000,toolTimeoutMs+5*60_000)});
    const result = new Promise((resolve,reject) => {
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data',chunk => {
        if (stdout.length + chunk.length > 4_000_000) {child.kill('SIGKILL');return;}
        stdout += chunk;
      });
      child.stderr.setEncoding('utf8').on('data',chunk => {stderr = (stderr + chunk).slice(-2000);});
      child.once('error',reject);
      child.once('close',code => resolve({code,stdout,stderr}));
    });
    try {
      if (child.pid) await onStart(child.pid);
      const {code,stdout,stderr} = await result;
      let raw;
      try { raw = JSON.parse(stdout); } catch { raw = {subtype:'invalid-output',is_error:true,errors:[stderr || 'Engine did not return JSON']}; }
      await writePrivateAtomic(join(runDir,'engine-result.json'),raw);
      return {raw,code,auth};
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  });
}
