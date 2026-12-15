"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {automaticSemgrep,args,normalize,safe,IMAGE}=require("../src/automatic-semgrep");
const endpoint="unix:///var/run/docker.sock",image="sha256:"+"a".repeat(64),file="src/code.py";
const files=[{name:file,readable:true},{name:"src/.semgrepignore",readable:true},{name:".gitignore",readable:true},{name:"private.key",readable:false},{name:"src/unchanged.py",readable:true}];
function fixture(){return {head:"a".repeat(40),ancestor:"b".repeat(40),names:[file,"src/.semgrepignore",".gitignore","private.key"],manifest:files,baseManifest:files,read:async(name,version)=>{assert.equal(name,file);return {text:version==="head"?"eval(user_input)\n":"print(user_input)\n"};},assertCurrent:async()=>{}};}
function output(hit=true,errors=[]){return JSON.stringify({results:hit?[{path:"/snapshot/"+file,check_id:"fixture.eval",start:{line:1,col:1},end:{line:1,col:16},extra:{severity:"ERROR",message:"private snippet",lines:"private snippet",is_ignored:false}}]:[],errors,paths:{scanned:[file]}});}
test("automatically scans both snapshots offline without repository control files",async()=>{
  const roots=[],calls=[];
  const r=await automaticSemgrep(fixture(),{endpoint,execute:async(cmd,a)=>{
    assert.equal(cmd,"docker");calls.push(a);
    if(a.includes("inspect")){assert.equal(a.at(-1),IMAGE);return {stdout:image};}
    if(a.includes("rm"))return {};
    assert.equal(a[a.indexOf("--network")+1],"none");assert.equal(a[a.indexOf("--pull")+1],"never");assert.ok(a.includes(image));assert.ok(a.includes("--oss-only"));assert.ok(a.includes("--metrics=off"));assert.ok(a.includes("--disable-nosem"));assert.ok(a.includes("--read-only"));
    const root=a[a.indexOf("--mount")+1].split("source=")[1].split(",target=")[0];roots.push(root);
    assert.equal(await fs.readFile(path.join(root,file),"utf8"),roots.length===1?"eval(user_input)\n":"print(user_input)\n");
    for(const p of ["src/.semgrepignore",".gitignore","private.key","src/unchanged.py"])await assert.rejects(fs.stat(path.join(root,p)),/ENOENT/);
    return {stdout:output(roots.length===1)};
  }});
  assert.equal(r.summary.generation.status,"partial");
  const h=await r.forFile(file,new Set(["RIGHT:1","LEFT:1"]));
  assert.equal(h.head.candidates[0].rule,"fixture.eval");
  assert.equal(h.head.candidates[0].intersectsChangedLines,true);
  assert.equal(h.base.candidates.length,0);
  assert.doesNotMatch(JSON.stringify(h),/private snippet/);
  assert.equal(calls.filter(a=>a.includes("rm")).length,2);
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
});
test("opt-out and missing image do not scan; malformed output and remote endpoints rejected",async()=>{
  let calls=0;const execute=async()=>{calls++;throw Error("missing");};
  assert.equal(await automaticSemgrep(fixture(),{enabled:false,endpoint,execute}),undefined);assert.equal(calls,0);
  assert.equal((await automaticSemgrep(fixture(),{endpoint,execute})).summary.generation.status,"unavailable");assert.equal(calls,1);
  assert.throws(()=>args("tcp://remote:2375",image,"harshwhinny-ab","/tmp/snapshot"));
  assert.throws(()=>normalize("{",new Set([file])));
  for(const p of ["../x.py","/x.py",".git/config","src/.semgrepignore","node_modules/a.js"])assert.equal(safe(p),false);
});
test("scanner failures and errors remain unavailable or partial; diagnostics are discarded",async()=>{
  const r=await automaticSemgrep(fixture(),{endpoint,execute:async(cmd,a)=>{
    if(a.includes("inspect"))return {stdout:image};
    if(a.includes("rm"))return {};
    return {stdout:output(true,[{message:"private diagnostic"}])};
  }});
  assert.equal(r.summary.generation.status,"partial");
  assert.doesNotMatch(JSON.stringify(r.summary),/private diagnostic/);
  const c=new AbortController();c.abort();await assert.rejects(automaticSemgrep(fixture(),{signal:c.signal,endpoint}),/aborted/i);
});
test("real community Semgrep scans a local synthetic rule offline",{skip:process.env.HARSHWHINNY_SEMGREP_SMOKE!=="1"},async()=>{
  const i=fixture();i.names=[file];
  const r=await automaticSemgrep(i);
  assert.ok(["available","partial"].includes(r.summary.generation.status),JSON.stringify(r.summary));
  const h=await r.forFile(file,new Set(["RIGHT:1","LEFT:1"]));
  assert.ok(h.head.candidates.some(x=>x.rule==="fixture.eval"),JSON.stringify(h));
  assert.equal(h.base.candidates?.length,0);
});
