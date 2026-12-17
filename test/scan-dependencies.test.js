"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {scanDependencies,args,eligible,normalizedReport,IMAGE}=require("../src/scan-dependencies");
const endpoint="unix:///var/run/docker.sock",image="sha256:"+"a".repeat(64),lock="package-lock.json";
const files=[{name:lock,readable:true},{name:"src/code.js",readable:true},{name:"osv-scanner.toml",readable:true},{name:"private/poetry.lock",readable:false},{name:"other/Cargo.lock",readable:true}];
function fixture(){return {head:"a".repeat(40),ancestor:"b".repeat(40),names:[lock,"src/code.js","osv-scanner.toml","private/poetry.lock"],manifest:files,baseManifest:files,read:async(name,version)=>{assert.equal(name,lock);return {text:version==="head"?"head":"base"};},assertCurrent:async()=>{}};}
function output(version="1.0",vulnerable=true){return JSON.stringify({results:[{source:{path:"/snapshot/"+lock,type:"lockfile"},packages:[{package:{name:"ansi-html",ecosystem:"npm",version},vulnerabilities:vulnerable?[{id:"GHSA-2222-3333-4444",aliases:[],details:"private raw details"}]:[]}]}]});}
test("requires an explicit request and never launches for unrelated changes",async()=>{
  let calls=0;const execute=async()=>{calls++;throw Error("must not run");};
  assert.equal(await scanDependencies(fixture(),{execute}),undefined);
  assert.equal(await scanDependencies(fixture(),{requested:false,execute}),undefined);
  const i=fixture();i.names=["src/code.js"];
  assert.equal((await scanDependencies(i,{requested:true,execute})).summary.generation.status,"not applicable");
  assert.equal(calls,0);
});
test("scans only changed readable lockfiles offline; treats vulnerability exit as evidence",async()=>{
  const roots=[],calls=[];
  const result=await scanDependencies(fixture(),{requested:true,endpoint,execute:async(cmd,a)=>{
    assert.equal(cmd,"docker");calls.push(a);
    if(a.includes("inspect")){assert.equal(a.at(-1),IMAGE);return {stdout:image};}
    if(a.includes("rm"))return {};
    assert.equal(a[a.indexOf("--network")+1],"none");assert.equal(a[a.indexOf("--pull")+1],"never");assert.ok(a.includes(image));assert.ok(a.includes("--offline"));assert.ok(a.includes("--no-resolve"));assert.ok(a.includes("--read-only"));
    assert.deepEqual(a.filter(x=>x.startsWith("--lockfile=")),["--lockfile=/snapshot/"+lock]);
    const root=a[a.indexOf("--mount")+1].split("source=")[1].split(",target=")[0];roots.push(root);
    assert.equal(await fs.readFile(path.join(root,lock),"utf8"),roots.length===1?"head":"base");
    for(const p of ["src/code.js","osv-scanner.toml","private/poetry.lock","other/Cargo.lock"])await assert.rejects(fs.stat(path.join(root,p)),/ENOENT/);
    if(roots.length===1)throw Object.assign(Error("found"),{code:1,stdout:output("1.0"),stderr:""});
    return {stdout:output("2.0",false),stderr:""};
  }});
  assert.equal(result.summary.generation.status,"available");
  assert.equal(result.forFile(lock).head.candidates[0].comparison,"not reported in comparable other snapshot");
  assert.doesNotMatch(JSON.stringify(result.forFile(lock)),/private raw details/);
  assert.equal(calls.filter(a=>a.includes("rm")).length,2);
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
});
test("missing DB or scanner failure does not claim a clean scan; diagnostics mark partial",async()=>{
  const unavailable=await scanDependencies(fixture(),{requested:true,endpoint,execute:async()=>{throw Error("missing image");}});
  assert.equal(unavailable.summary.generation.status,"unavailable");
  const r=await scanDependencies(fixture(),{requested:true,endpoint,execute:async(cmd,a)=>{
    if(a.includes("inspect"))return {stdout:image};
    if(a.includes("rm"))return {};
    return {stdout:output(),stderr:"warning: incomplete database"};
  }});
  assert.equal(r.summary.generation.status,"partial");
  assert.equal(r.summary.head.status,"partial");
});
test("rejects untrusted paths, remote endpoints, and malformed scan output",()=>{
  for(const p of ["../Cargo.lock","/Cargo.lock","node_modules/Cargo.lock","a,b/Cargo.lock","a:b/Cargo.lock","osv-scanner.toml"])assert.equal(eligible(p),false);
  assert.throws(()=>args("tcp://remote:2375",image,"harshwhinny-ab","/tmp/snapshot",[lock]));
  assert.throws(()=>normalizedReport("{",new Set([lock])));
  assert.equal(normalizedReport(JSON.stringify({results:[{source:{type:"lockfile",path:"/etc/passwd"},packages:[]}]}),new Set([lock])).seen,0);
});
test("real offline OSV scanner recognizes synthetic advisory",{skip:process.env.HARSHWHINNY_OSV_SMOKE!=="1"},async()=>{
  const i=fixture();
  i.read=async(name,version)=>({text:JSON.stringify({name:"fixture",version:"1.0.0",lockfileVersion:3,requires:true,packages:{"":{name:"fixture",version:"1.0.0",dependencies:{"ansi-html":version==="head"?"0.0.7":"0.0.8"}},"node_modules/ansi-html":{version:version==="head"?"0.0.7":"0.0.8"}}})});
  const r=await scanDependencies(i,{requested:true});
  assert.ok(["available","partial"].includes(r.summary.generation.status),JSON.stringify(r.summary));
  assert.ok(r.forFile(lock).head.candidates.some(x=>x.ids.includes("GHSA-2222-3333-4444")),JSON.stringify(r.summary));
  assert.equal(r.forFile(lock).base.candidates?.length,0);
});
