"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {automaticCodeReviewGraph,args,sanitize,IMAGE}=require("../src/automatic-code-review-graph");
const endpoint="unix:///var/run/docker.sock",image="sha256:"+"a".repeat(64);
const files=[{name:"src/core.py",readable:true},{name:"src/caller.py",readable:true},{name:".env",readable:false}];
function fixture(){
  return {head:"a".repeat(40),ancestor:"b".repeat(40),names:["src/core.py"],manifest:files,baseManifest:files,
    read:async(name,version)=>{assert.notEqual(name,".env");return {text:version==="head"?"head":"base"};},assertCurrent:async()=>{}};
}
const sample={nodes:[{qualified_name:"core",file_path:"/work/repo/src/core.py",docstring:"private"},{qualified_name:"caller",file_path:"/work/repo/src/caller.py"},{qualified_name:"outside",file_path:"/etc/passwd"}],
  edges:[{source:"caller",target:"core",kind:"CALLS"},{source:"outside",target:"core",kind:"CALLS"}]};
test("automatically builds both immutable snapshots using only a locally installed image",async()=>{
  const roots=[],calls=[];
  const result=await automaticCodeReviewGraph(fixture(),{endpoint,execute:async(cmd,a)=>{
    assert.equal(cmd,"docker");calls.push(a);
    if(a.includes("inspect")){assert.equal(a.at(-1),IMAGE);return {stdout:image+"\n"};}
    if(a.includes("rm"))return {};
    assert.equal(a[a.indexOf("--network")+1],"none");assert.equal(a[a.indexOf("--pull")+1],"never");assert.ok(a.includes("--read-only"));assert.ok(a.includes(image));
    const root=a[a.indexOf("--mount")+1].split("source=")[1].split(",target=")[0];roots.push(root);
    assert.equal(await fs.readFile(path.join(root,"src/core.py"),"utf8"),roots.length===1?"head":"base");
    await assert.rejects(fs.stat(path.join(root,".env")),/ENOENT/);
    return {stdout:JSON.stringify(sample)};
  }});
  assert.equal(result.summary.generation.status,"available");
  assert.equal(result.forFile("src/core.py").head.affected[0].path,"src/caller.py");
  assert.equal(result.forFile("src/core.py").base.affected[0].path,"src/caller.py");
  assert.equal(calls.filter(a=>a.includes("rm")).length,2);
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
  assert.doesNotMatch(JSON.stringify(result.summary),/private|\/work\/repo/);
});
test("missing image falls back without materializing or launching; opt-out skips all work",async()=>{
  let calls=0;const execute=async()=>{calls++;throw Error("image not installed");};
  assert.equal(await automaticCodeReviewGraph(fixture(),{enabled:false,endpoint,execute}),undefined);
  assert.equal(calls,0);
  const r=await automaticCodeReviewGraph(fixture(),{endpoint,execute});
  assert.equal(r.summary.generation.status,"unavailable");assert.equal(calls,1);
});
test("sanitizes only materialized paths, rejects ambiguous symbols, and rejects remote Docker",()=>{
  const g=sanitize({...sample,nodes:[...sample.nodes,{qualified_name:"core",file_path:"src/caller.py"}]},new Set(["src/core.py","src/caller.py"]));
  assert.equal(g.nodes.length,1);assert.equal(g.edges.length,0);
  assert.throws(()=>args("tcp://remote:2375",image,"harshwhinny-ab","/tmp/snapshot"),/Invalid/);
});
test("failed builds clean up and preserve cancellation",async()=>{
  const roots=[];
  const execute=async(cmd,a)=>{
    if(a.includes("inspect"))return {stdout:image};
    if(a.includes("rm"))return {};
    roots.push(a[a.indexOf("--mount")+1].split("source=")[1].split(",target=")[0]);throw Error("failed");
  };
  const r=await automaticCodeReviewGraph(fixture(),{endpoint,execute});
  assert.equal(r.summary.generation.status,"unavailable");
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
  const c=new AbortController();c.abort();await assert.rejects(automaticCodeReviewGraph(fixture(),{signal:c.signal,endpoint,execute}),/aborted/i);
});
test("real code-review-graph image generates a local graph",{skip:process.env.HARSHWHINNY_CRG_SMOKE!=="1"},async()=>{
  const index=fixture();
  index.read=async name=>({text:name==="src/core.py"?"def core():\n    return 1\n":"from core import core\n\ndef caller():\n    return core()\n"});
  const r=await automaticCodeReviewGraph(index);
  assert.equal(r.summary.generation.status,"available",JSON.stringify(r.summary));
  assert.ok(r.summary.head.coverage.indexedFiles>=2);
  assert.ok(r.summary.base.coverage.indexedFiles>=2);
  assert.ok(r.forFile("src/core.py").head.affected.some(x=>x.path==="src/caller.py"),JSON.stringify(r.forFile("src/core.py")));
});
