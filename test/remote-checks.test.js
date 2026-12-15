"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {remoteChecks}=require("../src/remote-checks");
const index={head:"a".repeat(40)},repository="owner/repo";
const check=(id,conclusion="success",extra={})=>({id,head_sha:index.head,name:"Check "+id,status:"completed",conclusion,output:{text:"private log"},...extra});
const status=(context,state)=>({context,state,description:"private status text",target_url:"https://example.org/private"});
test("binds remote metadata to HEAD, prioritizes failures, and never forwards logs or URLs",async()=>{
  const calls=[];
  const r=await remoteChecks({index,repository,request:async(route,opts)=>{
    calls.push(route);assert.equal(opts.method,"GET");assert.ok(route.includes("/commits/"+index.head+"/"));
    return route.includes("check-runs")?{total_count:3,check_runs:[check(1),check(2,"failure"),check(3,"success",{head_sha:"b".repeat(40)})]}:
      {sha:index.head,total_count:2,statuses:[status("lint","success"),status("build","pending")]};
  }});
  assert.equal(r.status,"partial");assert.deepEqual(r.checks.map(x=>x.result),["failure","success"]);
  assert.deepEqual(r.statuses.map(x=>x.result),["pending","success"]);
  assert.doesNotMatch(JSON.stringify(r),/private log|private status|example.org/);
  assert.equal(calls.length,2);
});
test("paginates, retains failure results ahead of successful ones, and reports truncation",async()=>{
  const r=await remoteChecks({index,repository,request:async route=>{
    if(!route.includes("check-runs"))return {sha:index.head,total_count:0,statuses:[]};
    return route.endsWith("page=1")?{total_count:51,check_runs:Array.from({length:50},(_,i)=>check(i+1))}:
      {total_count:51,check_runs:[check(51,"failure")]};
  }});
  assert.equal(r.status,"partial");assert.equal(r.checks.length,20);assert.equal(r.checks[0].name,"Check 51");
});
test("one unavailable endpoint or wrong status SHA does not invent a successful result",async()=>{
  const r=await remoteChecks({index,repository,request:async route=>{
    if(route.includes("check-runs"))return {total_count:0,check_runs:[]};
    return {sha:"b".repeat(40),total_count:1,statuses:[status("build","success")]};
  }});
  assert.equal(r.status,"partial");assert.deepEqual(r.statuses,[]);
  const missing=await remoteChecks({index,repository,request:async()=>{throw Error("forbidden");}});
  assert.equal(missing.status,"unavailable");
});
test("overall deadline bounds optional retrieval even for an uncooperative reader",async()=>{
  const r=await remoteChecks({index,repository,deadlineMs:25,request:async()=>new Promise(()=>{})});
  assert.equal(r.status,"unavailable");
});
test("cancellation propagates and no reader means no remote evidence",async()=>{
  const c=new AbortController();c.abort();
  await assert.rejects(remoteChecks({index,repository,request:async()=>{},signal:c.signal}),/aborted/i);
  assert.equal((await remoteChecks({index,repository})).status,"unavailable");
});
