"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {loadSemgrep}=require("../src/semgrep");
const p="src/core.js",manifest=[{name:p,readable:true},{name:"secret.key",readable:false},{name:"other.js",readable:true}];
const index={head:"a".repeat(40),ancestor:"b".repeat(40),names:[p,"secret.key"],manifest,baseManifest:manifest,
  read:async(name,version)=>{assert.equal(name,p);return {text:version==="head"?"one\ntwo\nthree\nfour\n":"one\ntwo\nthree\n"};}};
const match=(rule,line,level="WARNING",extra={})=>({check_id:rule,path:p,start:{line,col:1},end:{line,col:4},extra:{severity:level,lines:"secret snippet",message:"secret message",fix:"untrusted fix",...extra}});
const entry=(revision,results,errors=[],scanned=[p])=>({revision,report:{results,errors,paths:{scanned}}});
test("prioritizes changed spans, preserves rule severity, and omits raw scanner text",async()=>{
  const head=entry(index.head,[match("critical",1,"CRITICAL"),match("changed",2,"MEDIUM"),match("ignored",2,"HIGH",{is_ignored:true}),match("changed",2,"MEDIUM")]);
  const r=loadSemgrep(index,{head});
  const hit=(await r.forFile(p,new Set(["RIGHT:2"]))).head;
  assert.deepEqual(hit.candidates.map(x=>x.rule),["changed","ignored","critical"]);
  assert.equal(hit.candidates[1].ignored,true);
  assert.equal(hit.candidates[0].intersectsChangedLines,true);
  assert.equal(hit.candidates[2].intersectsChangedLines,false);
  assert.doesNotMatch(JSON.stringify(hit),/secret snippet|secret message|untrusted fix/);
  assert.equal(r.summary.head.coverage.acceptedCandidates,3);
});
test("rejects stale labels and separates removed lines from additions",async()=>{
  const head=entry(index.ancestor,[match("stale",2)]),base=entry(index.ancestor,[match("old",2)]);
  const r=loadSemgrep(index,{head,base});
  const hit=await r.forFile(p,new Set(["LEFT:2","RIGHT:3"]));
  assert.equal(hit.head.status,"unavailable");
  assert.equal(hit.base.candidates[0].intersectsChangedLines,true);
  assert.equal(loadSemgrep(index,undefined),undefined);
});
test("filters inaccessible, unrelated and traversal paths, invalid locations, and unscanned files",async()=>{
  const head=entry(index.head,[{...match("private",1),path:"secret.key"},{...match("other",1),path:"other.js"},
    {...match("outside",1),path:"../src/core.js"},match("bad",99),{...match("bad-range",2),end:{line:1,col:1}}]);
  const r=loadSemgrep(index,{head});
  const hit=await r.forFile(p,new Set(["RIGHT:2"]));
  assert.equal(hit.head.status,"partial");assert.equal(hit.head.invalidLocations,1);assert.deepEqual(hit.head.candidates,[]);
  assert.equal(r.summary.head.coverage.rejectedRecords,2);
  assert.equal((await r.forFile("secret.key",new Set())).head.status,"outside readable snapshot scope");
  const missing=loadSemgrep(index,{head:entry(index.head,[match("not-scanned",2)],[],[])});
  assert.equal((await missing.forFile(p,new Set())).head.status,"not reported scanned");
});
test("handles multiline exclusive end positions, bounds findings, and reports scanner errors",async()=>{
  const rows=Array.from({length:12},(_,n)=>match("rule."+n,2));
  const multi={...match("multiline",1,"HIGH"),end:{line:3,col:1}};
  const r=loadSemgrep(index,{head:entry(index.head,[multi,...rows],[{message:"private diagnostic"}])});
  const hit=(await r.forFile(p,new Set(["RIGHT:3"]))).head;
  assert.equal(hit.status,"partial");assert.equal(hit.candidates.length,10);assert.equal(hit.truncated,true);
  assert.equal(hit.candidates[0].rule,"multiline");assert.equal(hit.candidates[0].endLine,2);
  assert.equal(hit.candidates[0].intersectsChangedLines,false);
  assert.doesNotMatch(JSON.stringify(r.summary),/private diagnostic/);
});
test("rejects malformed reports and honors cancellation before reading source",async()=>{
  const c=new AbortController();c.abort();
  const bad=loadSemgrep(index,{head:{revision:index.head,report:{results:[]}}});
  assert.equal(bad.summary.head.status,"unavailable");
  const r=loadSemgrep(index,{head:entry(index.head,[match("rule",1)])},c.signal);
  await assert.rejects(r.forFile(p,new Set()),/aborted/i);
});
