"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {decodeScip}=require("../src/scip-binary"),{loadScip}=require("../src/scip");
const {automaticScip,containerArgs,IMAGE}=require("../src/automatic-scip");
const endpoint="unix:///var/run/docker.sock",image="sha256:"+"a".repeat(64);
function v(n){const a=[];while(n>=128){a.push(n%128+128);n=Math.floor(n/128);}a.push(n);return Buffer.from(a);}
const concat=(...a)=>Buffer.concat(a),num=(i,n)=>concat(v(i*8),v(n)),msg=(i,b)=>concat(v(i*8+2),v(b.length),b),str=(i,s)=>msg(i,Buffer.from(s)),packed=(i,a)=>msg(i,concat(...a.map(v)));
const symbol="scip-typescript npm example 1 core/core().",core="src/core.ts",caller="src/caller.ts";
const occ=(roles,typed=false)=>concat(str(2,symbol),num(3,roles),typed?msg(8,concat(num(1,0),num(3,4))):packed(1,[0,0,4]),msg(4,Buffer.from("private documentation")));
const doc=(p,o)=>msg(2,concat(str(1,p),msg(2,o),str(5,"private source")));
const data=concat(msg(1,str(3,"file:///private/root")),doc(core,occ(1,true)),doc(caller,occ(0)));
const files=[{name:core,readable:true},{name:caller,readable:true},{name:".env",readable:false}];
function fixture(){return {head:"a".repeat(40),ancestor:"b".repeat(40),names:[core],manifest:files,baseManifest:files,read:async(name,version)=>{assert.notEqual(name,".env");return {text:version==="head"?"head":"base"};},assertCurrent:async()=>{}};}
test("decodes concatenated protobuf documents, packed and typed ranges, and discards source metadata",()=>{
  const result=decodeScip(data);
  assert.equal(result.documents.length,2);
  assert.deepEqual(result.documents[0].occurrences[0].singleLineRange,{line:0,endCharacter:4});
  assert.deepEqual(result.documents[1].occurrences[0].range,[0,0,4]);
  assert.doesNotMatch(JSON.stringify(result),/private/);
  const i=fixture(),r=loadScip(i,{head:{revision:i.head,binary:data}});
  assert.equal(r.forFile(core,new Set(["RIGHT:1"])).head.affected[0].path,caller);
  assert.equal(loadScip(i,{head:{revision:i.head,binary:data,index:{documents:[]}}}).summary.head.status,"unavailable");
});
test("decodes implementation relationships and typed enclosing ranges",()=>{
  const impl="scip-typescript npm example 1 impl/impl().";
  const binary=concat(doc(core,concat(occ(1),msg(11,concat(num(1,0),num(3,3))))),
    msg(2,concat(str(1,caller),msg(2,concat(str(2,impl),num(3,1),num(1,0),num(1,0),num(1,4))),msg(3,concat(str(1,impl),msg(4,concat(str(1,symbol),num(3,1))))))));
  const r=decodeScip(binary);
  assert.equal(r.documents[0].occurrences[0].multiLineEnclosingRange.endLine,3);
  assert.equal(r.documents[1].symbols[0].relationships[0].isImplementation,true);
  const i=fixture();assert.equal(loadScip(i,{head:{revision:i.head,binary}}).forFile(core,new Set(["RIGHT:2"])).head.affected[0].kind,"implementation");
});
test("fails closed on invalid/truncated binary, oversized ranges and unsupported wire types",()=>{
  for(const b of [Buffer.alloc(0),Buffer.from([0]),Buffer.from([18,100]),Buffer.from([0x80]),Buffer.from([19]),doc(core,packed(1,[0,1,2,3,4]))])assert.throws(()=>decodeScip(b));
  const i=fixture();assert.equal(loadScip(i,{head:{revision:i.head,binary:Buffer.from([18,100])}}).summary.head.status,"unavailable");
});
test("generates and decodes both snapshots using the installed offline image",async()=>{
  const roots=[],calls=[];
  const r=await automaticScip(fixture(),{endpoint,execute:async(cmd,a,opts)=>{
    assert.equal(cmd,"docker");calls.push(a);
    if(a.includes("inspect")){assert.equal(a.at(-1),IMAGE);return {stdout:image};}
    if(a.includes("rm"))return {};
    assert.equal(opts.encoding,"buffer");
    assert.equal(a[a.indexOf("--network")+1],"none");assert.equal(a[a.indexOf("--pull")+1],"never");assert.ok(a.includes(image));assert.ok(a.includes("--read-only"));
    const root=a[a.indexOf("--mount")+1].split("source=")[1].split(",target=")[0];roots.push(root);
    assert.equal(await fs.readFile(path.join(root,core),"utf8"),roots.length===1?"head":"base");
    await assert.rejects(fs.stat(path.join(root,".env")),/ENOENT/);
    return {stdout:data};
  }});
  assert.equal(r.summary.generation.status,"available");
  assert.equal(r.forFile(core,new Set(["RIGHT:1"])).head.affected[0].path,caller);
  assert.equal(r.forFile(core,new Set(["LEFT:1"])).base.affected[0].path,caller);
  assert.equal(calls.filter(a=>a.includes("rm")).length,2);
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
});
test("missing image and opt-out never launch a container; cancellation propagates",async()=>{
  let n=0;const execute=async()=>{n++;throw Error("missing image");};
  assert.equal(await automaticScip(fixture(),{enabled:false,endpoint,execute}),undefined);assert.equal(n,0);
  assert.equal((await automaticScip(fixture(),{endpoint,execute})).summary.generation.status,"unavailable");assert.equal(n,1);
  assert.throws(()=>containerArgs("tcp://remote:2375",image,"harshwhinny-ab","/tmp/snapshot"));
  const c=new AbortController();c.abort();await assert.rejects(automaticScip(fixture(),{signal:c.signal,endpoint,execute}),/aborted/i);
});
test("real local indexer generates a binary with cross-file references",{skip:process.env.HARSHWHINNY_SCIP_SMOKE!=="1"},async()=>{
  const i=fixture();i.read=async name=>({text:name===core?"export function core(){return 1;}\n":"import {core} from './core';\nexport const value=core();\n"});
  const r=await automaticScip(i);
  assert.equal(r.summary.generation.status,"available",JSON.stringify(r.summary));
  assert.ok(r.forFile(core,new Set(["RIGHT:1"])).head.affected.some(x=>x.path===caller),JSON.stringify(r.summary));
});
