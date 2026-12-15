"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {extractRefs,linkedContext}=require("../src/linked-context");
const repository="owner/repo",index={head:"a".repeat(40),base:"b".repeat(40)};
const pr={number:7,state:"open",head:{sha:index.head},base:{sha:index.base,repo:{full_name:repository}},title:"Fix #12",body:"Related GH-13"};
const issue=n=>({number:n,title:"Acceptance criteria",body:"Expected behavior",state:"open"});
test("extracts distinct own-repository references, not self, foreign, or malformed references",()=>{
  assert.deepEqual(extractRefs(repository,7,"#7 #12 GH-13 owner/repo#12 https://github.com/OWNER/repo/pull/14 other/repo#99 https://github.com/owner/private/issues/98 #0 #20x GH-42x"),[12,13,14]);
  assert.deepEqual(extractRefs(repository,7,"x".repeat(10000)+" #1"),[]);
});
test("retrieves only same-repo issue and PR metadata and preserves truncation",async()=>{
  const calls=[];
  const request=async(route,opts)=>{
    calls.push(route);assert.equal(opts.method,"GET");
    if(route.endsWith("/pulls/7"))return {...pr,body:"GH-13 owner/private#99 #12"};
    return {...issue(Number(route.split("/").at(-1))),body:"x".repeat(2000),pull_request:{}};
  };
  const r=await linkedContext({index,repository,number:7,request});
  assert.equal(r.status,"available");
  assert.deepEqual(r.references.map(x=>x.number),[12,13]);
  assert.ok(r.references.every(x=>x.bodyTruncated&&x.type==="pull_request"));
  assert.ok(calls.every(x=>x.startsWith("repos/owner/repo/")));
});
test("does not fetch linked records for a mismatched PR head, base, number or repository",async()=>{
  for(const bad of [{head:{sha:"c"}},{base:{sha:"c"}},{number:8},{base:{...pr.base,repo:{full_name:"owner/other"}}}]){
    let calls=0;
    const r=await linkedContext({index,repository,number:7,request:async()=>{calls++;return {...pr,...bad};}});
    assert.equal(r.status,"unavailable");assert.equal(calls,1);
  }
});
test("missing linked records and caps degrade without preventing review",async()=>{
  const r=await linkedContext({index,repository,number:7,request:async route=>{
    if(route.includes("/pulls/"))return {...pr,title:"",body:"#1 #2 #3 #4 #5 #6 #8"};
    const n=Number(route.split("/").at(-1));
    if(n===2)throw Error("not found");
    return issue(n);
  }});
  assert.equal(r.status,"partial");
  assert.deepEqual(r.references.map(x=>x.number),[1,3,4,5]);
});
test("deadline retains resolved prefix even if reader ignores its signal",async()=>{
  const r=await linkedContext({index,repository,number:7,deadlineMs:25,request:async route=>{
    if(route.includes("/pulls/"))return pr;
    if(route.endsWith("/12"))return issue(12);
    return new Promise(()=>{});
  }});
  assert.equal(r.status,"partial");assert.equal(r.references.length,1);
});
test("user cancellation propagates and unavailable reader is optional",async()=>{
  const c=new AbortController();c.abort();
  await assert.rejects(linkedContext({index,repository,number:7,request:async()=>pr,signal:c.signal}),/aborted/i);
  assert.equal((await linkedContext({index,repository,number:7})).status,"unavailable");
});
