#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { loadConfig } from './deps-triage-config.mjs';
import { loadPilot, pilotInWindow } from './deps-triage-pilot.mjs';
import { skipReason } from './deps-triage-plan.mjs';
import { repositoryInventory } from './deps-triage-inventory.mjs';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

import { createLedger } from './deps-triage-ledger.mjs';
import { finishRunWorktree } from './deps-triage-worktree.mjs';
import { renderRun, writeReport } from './deps-triage-report.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

async function ghRead(argv) {
  const { stdout } = await exec('gh', argv, { timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

export function formatInventory(inventory, attempts = {}) {
  if (inventory.status !== 'ok') return [inventory.repository + ' ' + inventory.status + ' ' + inventory.reason];
  const lines = [inventory.repository + ' ' + inventory.pullRequests.length + ' pull requests, ' + inventory.updates.length + ' updates'];
  const updates = new Map(inventory.updates.map(update => [update.key, update]));
  for (const pr of inventory.pullRequests) {
    const failures = pr.failingChecks.length ? ' (' + pr.failingChecks.join(', ') + ')' : '';
    lines.push('  #' + pr.number + ' ' + pr.checkState + failures + ' ' + pr.title);
    for (const key of pr.updateKeys) {
      const update = updates.get(key);
      const entry = attempts[key];
      const reason = skipReason(update,entry);
      if (reason === 'pending-candidate') {
        lines.push('    ' + key + ' pending candidate ' + entry.pendingCandidate);
        continue;
      }
      if (reason === 'declined') {
        lines.push('    ' + key + ' declined at ' + update.version + ' · ' + entry.citedPath);
        continue;
      }
      if (reason === 'needs-owner' || reason === 'infrastructure-hold') {
        const reasons = reason === 'infrastructure-hold' ? entry.infrastructureReasons : entry.reasons;
        lines.push('    ' + key + ' ' + reason + ' · ' + reasons.join(' / ') + ' · deps:triage -- retry --repo ' + inventory.repository + ' --update ' + key);
        continue;
      }
      const readiness = update.class === 'unclassified' ? 'needs classification'
        : update.cooling ? 'cooling until ' + update.eligibleAt : 'ready';
      lines.push('    ' + key + ' ' + update.class + ' ' + readiness);
    }
  }
  return lines;
}

async function requirePrivateDirectory(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o077)) {
    throw new Error(path + ' must be a private directory (mode 0700)');
  }
}

export async function main(args, {
  root = repositoryRoot, gh = ghRead, now = () => new Date(), output = console.log, passDependencies,
} = {}) {
  const [command, ...extra] = args[0] === '--' ? args.slice(1) : args;
  const { values, positionals } = parseArgs({args:extra,allowPositionals:true,options:{
    all:{type:'boolean'},pilot:{type:'boolean'},repo:{type:'string'},class:{type:'string'},update:{type:'string'},reason:{type:'string'},
  }});
  const flags = Object.keys(values);
  const supported = {inventory:[],control:['repo'],status:[],schedule:[],pilot:[],run:['repo','class','update','all','pilot'],finish:[],resume:['reason'],retry:['repo','update']};
  if (!Object.hasOwn(supported,command) || flags.some(key => !supported[command].includes(key)) ||
      positionals.length !== (['finish','schedule','pilot'].includes(command) ? 1 : 0)) throw new Error('Usage: deps:triage -- inventory | status | schedule probe|install|status|uninstall | pilot start|report | control --repo SLUG | run --all [--pilot] | run --repo SLUG [--class routine|major] [--update KEY] | finish ID | resume --reason TEXT | retry --repo SLUG --update KEY');

  if (values.all && (values.repo || values.update || values.class) || values.pilot && !values.all) throw Error('Cannot combine these run scopes');
  const action = positionals[0];
  if (command === 'schedule' && !['probe','install','status','uninstall'].includes(action) ||
      command === 'pilot' && !['start','report'].includes(action)) throw Error('Unknown ' + command + ' action');
  const stateDir = join(root, '.sutura', 'deps-triage');
  if (!(await lstat(join(root, '.sutura'))).isDirectory()) throw new Error('.sutura must be a directory');
  await requirePrivateDirectory(stateDir);
  async function readConfig() {
    const path = join(stateDir,'config.json');
    const info = await lstat(path);
    if (!info.isFile() || (info.mode & 0o077)) throw Error(path + ' must be a private regular file (mode 0600)');
    return loadConfig(path);
  }
  let config;
  const ledger = createLedger(stateDir,{now});
  if (command === 'status') { output(JSON.stringify(await ledger.status(),null,2)); return 0; }
  async function schedule() {
    const {scheduleCommand,hasActiveScheduleReceipt} = await import('./deps-triage-schedule.mjs');
    const recorded = ['status','uninstall'].includes(action) && await hasActiveScheduleReceipt(stateDir);
    const settings = recorded ? {engine:{bin:'claude'}} : await readConfig();
    const result = await scheduleCommand(action,{root,stateDir,config:settings,now});
    output(JSON.stringify(result,null,2));
    return result.ok ? 0 : 1;
  }
  if (command === 'schedule' && action === 'status') return schedule();
  if (command !== 'inventory') {
    const release = await ledger.lock();
    try {
      if (command === 'schedule') return await schedule();
      if (command === 'pilot') {
        const {pilotStart,pilotReport} = await import('./deps-triage-pilot.mjs');
        const result = action === 'start' ? await pilotStart({stateDir,ledger,config:await readConfig(),gh,now}) : await pilotReport({stateDir,ledger,now});
        output(JSON.stringify(result,null,2)); return 0;
      }
      if (command === 'resume') { await ledger.resume(values.reason); return 0; }
      if (command === 'finish') {
        await ledger.getRun(positionals[0]); // Reject unknown IDs before examining other runs.
        await ledger.recover();
        const run = await ledger.getRun(positionals[0]);
        const { reconcileRunWorkers } = await import('./deps-triage-recovery.mjs');
        await reconcileRunWorkers(ledger,run);
        if (!run.creation || run.cleanup?.status === 'removed') { output('No recorded worktree to remove'); return 0; }
        const cleanup = await finishRunWorktree(run.creation,{candidateSha:run.candidateSha,allowUnintegrated:true});
        await writeReport(ledger.runDir(run.runId),await ledger.updateRun(run.runId,{cleanup}));
        output(JSON.stringify(cleanup));
        return cleanup.status === 'removed' ? 0 : 1;
      }
      config = await readConfig();
      const recordedPilot = command === 'run' ? await loadPilot(stateDir) : null;
      const pilot = pilotInWindow(recordedPilot,now()) ? recordedPilot : null;
      if (values.pilot && recordedPilot && !pilot) throw Error('Outside the recorded pilot window');
      if (values.pilot && !pilot) throw Error('Pilot missing. Run pilot start before the scheduled pass.');
      if (values.all) {
        const {runAll} = await import('./deps-triage-pass.mjs');
        const pass = await runAll({stateDir,ledger,config,gh,now,pilot,pilotOnly:values.pilot === true,dependencies:passDependencies});
        output(JSON.stringify({passId:pass.passId,state:pass.state,reason:pass.reason,tracking:pass.tracking,repositories:pass.repositories.map(({inventory,...row}) => row)},null,2));
        return pass.state === 'complete' ? 0 : 1;
      }
      const repo = config.repositories.find(item => item.slug === values.repo);
      if (!repo) throw new Error('Supply --repo with a configured slug');
      if (command === 'retry') {
        if (!values.update) throw new Error('Supply --update with an exact update key');
        const cleared = await ledger.retry(repo.slug,values.update);
        output(cleared ? 'Retry mark cleared' : 'No retry mark for that update'); return cleared ? 0 : 1;
      }
      await ledger.assertRunnable();
      const { reconcileInterrupted } = await import('./deps-triage-recovery.mjs');
      await reconcileInterrupted(ledger);
      if (command === 'control') {
        const {runBaseControl} = await import('./deps-triage-control.mjs');
        const result = await runBaseControl({repo,ledger,worktreeRoot:config.worktreeRoot});
        output(renderRun(result));
        return result.state === 'base-passed' && result.cleanup?.status === 'removed' ? 0 : 1;
      }
      const inventory = await repositoryInventory(repo,gh,now(),config.minAgeDays);
      const { runRepository } = await import('./deps-triage-run.mjs');
      const {pilotBudgetRemaining} = await import('./deps-triage-pass.mjs');
      const enrollment = pilot?.repositories.includes(repo.slug) ? pilot : null;
      const {runs,skipped} = await runRepository({repo,config:enrollment ? {...config,budgets:enrollment.budgets} : config,ledger,inventory,options:values,
        pilotId:enrollment?.pilotId,remainingBudget:() => pilotBudgetRemaining(enrollment,ledger,now())});
      for (const run of runs) output(renderRun(run));
      return runs.every(run => ['candidate-ready','no-change','declined'].includes(run.state)) && !skipped.some(row => row.reason === 'budget') ? 0 : 1;
    } finally { await release(); }
  }
  config = await readConfig();
  const observed = now();
  const pilot = await loadPilot(stateDir);
  const inWindow = pilotInWindow(pilot,observed);
  const day = observed.toISOString().slice(0, 10);
  const inventoryRoot = join(stateDir, 'inventory');
  const directory = join(inventoryRoot, day);
  const directories = [inventoryRoot,directory];
  const pilotRoot = join(stateDir,'pilot-inventories');
  if (inWindow) directories.push(pilotRoot,join(pilotRoot,pilot.pilotId));
  for (const path of directories) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await requirePrivateDirectory(path);
  }
  // Inventory is a point-in-time informational report. Run decisions read the ledger again under the lock.
  const attempts = await ledger.readUpdatesByRepository(config.repositories.map(repo => repo.slug));
  let succeeded = 0;
  for (const repo of config.repositories) {
    const inventory = await repositoryInventory(repo,gh,observed,config.minAgeDays);
    const filename = repo.slug.replace('/', '__') + '.json';
    if (inWindow && pilot.repositories.includes(repo.slug)) {
      await writePrivateAtomic(join(pilotRoot,pilot.pilotId,randomUUID()+'.json'),inventory);
    }
    await writePrivateAtomic(join(directory, filename), inventory);
    for (const line of formatInventory(inventory,attempts.get(repo.slug))) output(line.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' '));
    if (inventory.status === 'ok') succeeded++;
  }
  return succeeded ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
