"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createSessionAdapter}=require("../src/sweetiebot");
function fixture(){
  let bridge,closed=0,disposed=0,opens=0,options;
  const adapter=createSessionAdapter({vscode:{},repository:"owner/repo",project:"",
    chatgptMergeUrl:()=>"https://chatgpt.com/",approvePrompt:async()=>true,
    createHandoff:async(_,opts)=>{
      options=opts;
      bridge={url:"http://127.0.0.1:1234/lindsey-merge/12345678-1234-1234-1234-123456789abc",setPrompt(value){this.prompt=value;},dispose(){disposed++;}};
      return bridge;
    },
    openWorkflow:async(_,url)=>{opens++;assert.match(url,/sweetiebot_sync_preview=1/);return async()=>{closed++;};}});
  return {adapter,get bridge(){return bridge;},get options(){return options;},get closed(){return closed;},get disposed(){return disposed;},get opens(){return opens;}};
}
async function untilOpen(f,count){
  for(let i=0;i<100&&f.opens<count;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.opens,count);
}
test("existing browser handoff validates round and preserves context in memory",async()=>{
  const f=fixture();
  const first=f.adapter.runSession({kind:"review",sessionId:"one",round:0,prompt:"initial patch"});
  await untilOpen(f,1);
  const envelope={version:1,repository:"owner/repo",results:[{sessionId:"one",round:0,answer:{requests:[{path:"a"}]}}]};
  assert.throws(()=>f.options.validate({...envelope,repository:"wrong/repo"}),/match/);
  await f.options.execute(envelope);
  assert.deepEqual(await first,{requests:[{path:"a"}]});
  const second=f.adapter.runSession({kind:"review",sessionId:"one",round:1,prompt:"related evidence"});
  await untilOpen(f,2);
  assert.match(f.bridge.prompt,/initial patch/);assert.match(f.bridge.prompt,/related evidence/);
  await f.options.execute({...envelope,results:[{sessionId:"one",round:1,answer:{findings:[],notes:"done"}}]});
  assert.deepEqual(await second,{findings:[],notes:"done"});
  assert.equal(f.closed,2);assert.equal(f.disposed,2);f.adapter.dispose();
});
test("cancellation closes the owned browser and local handoff",async()=>{
  const f=fixture(),controller=new AbortController();
  const pending=f.adapter.runSession({kind:"review",sessionId:"one",round:0,prompt:"patch",signal:controller.signal});
  const rejection=assert.rejects(pending,/cancelled/);
  await untilOpen(f,1);controller.abort(Error("cancelled"));await rejection;
  assert.equal(f.closed,1);assert.equal(f.disposed,1);f.adapter.dispose();
});

test("rejects a second concurrent GPT turn and accepts the next sequential file",async()=>{
  const f=fixture();
  const pending=f.adapter.runSession({kind:"review",sessionId:"one",round:0,prompt:"first"});
  await assert.rejects(f.adapter.runSession({kind:"review",sessionId:"two",round:0,prompt:"parallel"}),/one GPT/);
  await untilOpen(f,1);
  await f.options.execute({version:1,repository:"owner/repo",results:[{sessionId:"one",round:0,answer:{findings:[],notes:"done"}}]});
  await pending;
  const second=f.adapter.runSession({kind:"summary",sessionId:"one",round:1,prompt:"summary"});
  await untilOpen(f,2);
  await f.options.execute({version:1,repository:"owner/repo",results:[{sessionId:"one",round:1,answer:{summary:"done"}}]});
  assert.deepEqual(await second,{summary:"done"});
  f.adapter.dispose();
});
