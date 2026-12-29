import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, renameSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncRouting } from './ci-routing-sync.mjs';
import { protectedLoaderScript } from './ci-routing-workflow-v2.mjs';
function fixture(fn) { const root=mkdtempSync(join(tmpdir(),'sutura-routing-sync-')); try{mkdirSync(join(root,'.github'));writeFileSync(join(root,'.github/ci-cadence.json'),JSON.stringify({schemaVersion:1,repository:'example/project'}));fn(root);}finally{rmSync(root,{recursive:true,force:true});} }
test('check is read-only; installation is explicit and deterministic',()=>fixture(root=>{
 assert.equal(syncRouting({root}).ok,false);assert.equal(existsSync(join(root,'scripts/ci-routing-v2.mjs')),false);
 assert.equal(syncRouting({root,install:true}).ok,true);assert.equal(syncRouting({root}).ok,true);
 const marker=readFileSync(join(root,'.github/sutura-routing.json'),'utf8');syncRouting({root,install:true});assert.equal(readFileSync(join(root,'.github/sutura-routing.json'),'utf8'),marker);
}));
test('drift is visible and cannot overwrite unowned local code',()=>fixture(root=>{
 mkdirSync(join(root,'scripts'));writeFileSync(join(root,'scripts/ci-routing-v2.mjs'),'unowned code');assert.throws(()=>syncRouting({root,install:true}),/unowned/);assert.equal(readFileSync(join(root,'scripts/ci-routing-v2.mjs'),'utf8'),'unowned code');
}));
test('managed drift needs an explicit install; corrupt ownership cannot be adopted',()=>fixture(root=>{
 syncRouting({root,install:true});writeFileSync(join(root,'scripts/ci-routing-v2.mjs'),'changed');assert.equal(syncRouting({root}).ok,false);assert.equal(readFileSync(join(root,'scripts/ci-routing-v2.mjs'),'utf8'),'changed');assert.equal(syncRouting({root,install:true}).ok,true);
 writeFileSync(join(root,'.github/sutura-routing.json'),JSON.stringify({owner:'other'}));assert.throws(()=>syncRouting({root,install:true}),/ownership/);
}));
test('a target without cadence policy is not turned into a new routing consumer',()=>fixture(root=>{
 rmSync(join(root,'.github/ci-cadence.json'));assert.throws(()=>syncRouting({root,install:true}),/policy/);
}));

test('installation rejects symlink leaves and parents without altering outside bytes',()=>{
 for(const target of ['module','marker','scripts-parent','github-parent','dangling'])fixture(root=>{
  syncRouting({root,install:true});const outside=mkdtempSync(join(tmpdir(),'sutura-routing-outside-'));
  try {
   const external=join(outside,'external');writeFileSync(external,'outside bytes');
   if(target==='module'||target==='dangling'){rmSync(join(root,'scripts/ci-routing-v2.mjs'));symlinkSync(target==='dangling'?join(outside,'missing'):external,join(root,'scripts/ci-routing-v2.mjs'));}
   if(target==='marker'){writeFileSync(external,readFileSync(join(root,'.github/sutura-routing.json')));rmSync(join(root,'.github/sutura-routing.json'));symlinkSync(external,join(root,'.github/sutura-routing.json'));}
   if(target==='scripts-parent'){renameSync(join(root,'scripts'),join(root,'saved-scripts'));symlinkSync(outside,join(root,'scripts'));}
   if(target==='github-parent'){writeFileSync(join(outside,'ci-cadence.json'),readFileSync(join(root,'.github/ci-cadence.json')));writeFileSync(join(outside,'sutura-routing.json'),readFileSync(join(root,'.github/sutura-routing.json')));renameSync(join(root,'.github'),join(root,'saved-github'));symlinkSync(outside,join(root,'.github'));}
   const before=readFileSync(external,'utf8');assert.throws(()=>syncRouting({root,install:true}),/symlink/,target);assert.equal(readFileSync(external,'utf8'),before,target);assert.equal(existsSync(join(outside,'missing')),false);
  }finally{rmSync(outside,{recursive:true,force:true});}
 });
});
test('atomic replacement does not mutate another hard link to a managed file',()=>fixture(root=>{
 syncRouting({root,install:true});const outside=mkdtempSync(join(tmpdir(),'sutura-routing-hardlink-'));try{
  const file=join(root,'scripts/ci-routing-v2.mjs'),external=join(outside,'original');writeFileSync(file,'managed drift');linkSync(file,external);
  assert.equal(syncRouting({root,install:true}).ok,true);assert.equal(readFileSync(external,'utf8'),'managed drift');
 }finally{rmSync(outside,{recursive:true,force:true});}
}));

// Workflows carry a literal copy of the loader. 50ceb19 is the first loader Sutura shipped with policy checks.
const earlierPolicyLoader=readFileSync(new URL('./__fixtures__/ci-routing/policy-loader-50ceb19.sh',import.meta.url),'utf8').trimEnd();
const block=(text,indent)=>text.split('\n').map(line=>line?' '.repeat(indent)+line:line).join('\n');
const workflow=(loader,header='|')=>`# reviewed header comment
name: CI Fast
on:
  push:
    branches: [ develop ]   # spacing kept
jobs:
  fast:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - name: Protected cadence checks
        run: ${header}
${block(loader.trimEnd(),10)}
      - name: Later step
        run: echo "done"   # trailing comment
`;
function loaderFixture(files,fn){fixture(root=>{syncRouting({root,install:true});mkdirSync(join(root,'.github/workflows'));for(const [name,text] of Object.entries(files))writeFileSync(join(root,'.github/workflows',name),text);fn(root,name=>readFileSync(join(root,'.github/workflows',name),'utf8'));});}

test('an old loader inside a workflow is drift even when both modules and the marker are current',()=>loaderFixture({'ci-fast.yml':workflow(earlierPolicyLoader)},root=>{
 const result=syncRouting({root});assert.equal(result.ok,false);
 assert.deepEqual(result.differences,[{file:'.github/workflows/ci-fast.yml',job:'fast',reason:'embedded loader differs from the canonical loader'}]);
}));
test('install replaces only the loader text and keeps every other byte',()=>{
 for(const header of ['|','|-'])loaderFixture({'ci-fast.yml':workflow(earlierPolicyLoader,header),'other.yml':'name: Other\njobs: {}\n'},(root,read)=>{
  assert.equal(syncRouting({root,install:true}).ok,true);
  assert.equal(read('ci-fast.yml'),workflow(protectedLoaderScript({policyChecks:true})));assert.equal(read('other.yml'),'name: Other\njobs: {}\n');
  assert.equal(syncRouting({root}).ok,true);const once=read('ci-fast.yml');syncRouting({root,install:true});assert.equal(read('ci-fast.yml'),once);
 });
});
test('two old loaders in one workflow are both replaced',()=>{
 const second=loader=>workflow(loader).slice(workflow(loader).indexOf('  fast:')).replace('  fast:','  second:');
 loaderFixture({'ci.yml':workflow(earlierPolicyLoader)+second(earlierPolicyLoader)},(root,read)=>{
  assert.deepEqual(syncRouting({root}).differences.map(item=>item.job),['fast','second']);syncRouting({root,install:true});
  const current=protectedLoaderScript({policyChecks:true});assert.equal(read('ci.yml'),workflow(current)+second(current));
 });
});
test('the marker is written last, so an interrupted installation still reports drift',()=>loaderFixture({'ci-fast.yml':workflow(earlierPolicyLoader)},root=>{
 const markerPath=join(root,'.github/sutura-routing.json'),marker=JSON.stringify({schemaVersion:2,owner:'sutura',files:{}});writeFileSync(markerPath,marker);
 const workflows=join(root,'.github/workflows');chmodSync(workflows,0o555);
 try{assert.throws(()=>syncRouting({root,install:true}),/EACCES/);}finally{chmodSync(workflows,0o755);}
 assert.equal(readFileSync(markerPath,'utf8'),marker);assert.equal(syncRouting({root}).ok,false);assert.equal(syncRouting({root,install:true}).ok,true);assert.equal(syncRouting({root}).ok,true);
}));
test('current plain and policy loaders and unrelated steps are not drift',()=>loaderFixture({'plain.yml':workflow(protectedLoaderScript()),'policy.yml':workflow(protectedLoaderScript({policyChecks:true})),'unrelated.yml':workflow('echo ci-routing-v2.mjs is mentioned only')},(root,read)=>{
 assert.deepEqual(syncRouting({root}).differences,[]);const before=read('plain.yml');syncRouting({root,install:true});assert.equal(read('plain.yml'),before);
}));
test('install stops before any write when a loader was edited by hand or a workflow is unreadable',()=>{
 for(const [text,pattern] of [[workflow(earlierPolicyLoader.replace('set -euo pipefail','set -uo pipefail')),/ci-fast\.yml.*fast.*unknown loader/],['jobs: [unclosed ci-routing-v2.mjs\n',/ci-fast\.yml.*YAML/]])loaderFixture({'a-old.yml':workflow(earlierPolicyLoader),'ci-fast.yml':text},(root,read)=>{
  writeFileSync(join(root,'scripts/ci-routing-v2.mjs'),'managed drift');
  assert.throws(()=>syncRouting({root,install:true}),pattern);
  assert.equal(readFileSync(join(root,'scripts/ci-routing-v2.mjs'),'utf8'),'managed drift');assert.equal(read('a-old.yml'),workflow(earlierPolicyLoader));assert.equal(read('ci-fast.yml'),text);
 });
});
test('a symlinked workflow is refused without altering the outside file',()=>loaderFixture({},root=>{
 const outside=mkdtempSync(join(tmpdir(),'sutura-routing-workflow-'));try{const external=join(outside,'ci.yml');writeFileSync(external,workflow(earlierPolicyLoader));symlinkSync(external,join(root,'.github/workflows/ci.yml'));
  assert.throws(()=>syncRouting({root,install:true}),/symlink/);assert.equal(readFileSync(external,'utf8'),workflow(earlierPolicyLoader));
 }finally{rmSync(outside,{recursive:true,force:true});}
}));
