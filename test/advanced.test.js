"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {createOllamaSession,createOllamaEmbed,createCloudSession}=require("../src/models");
const {recordFeedback,relevantFeedback}=require("../src/feedback");
const {verifyFindings}=require("../src/verification");
const turn={sessionId:"review",round:0,prompt:"review evidence"};
const reply=value=>({ok:true,text:async()=>JSON.stringify(value)});
test("local model uses JSON and refuses remote or unapproved requests",async()=>{
  assert.throws(()=>createOllamaSession({model:"local",endpoint:"https://example.org",approvePrompt:async()=>true}),/loopback/);
  let calls=0;
  const run=createOllamaSession({model:"local",approvePrompt:async()=>true,fetchImpl:async(url,options)=>{
    calls++;assert.equal(url,"http://127.0.0.1:11434/api/chat");assert.equal(JSON.parse(options.body).stream,false);
    return reply({message:{content:JSON.stringify({findings:[],notes:"done"})}});
  }});
  assert.deepEqual(await run(turn),{findings:[],notes:"done"});assert.equal(calls,1);
  const denied=createCloudSession({model:"explicit",apiKey:"fixture",approvePrompt:async()=>false,fetchImpl:async()=>{throw Error("must not send");}});
  await assert.rejects(denied(turn),/denied/);
  const embed=createOllamaEmbed({model:"embed",approveText:async()=>true,fetchImpl:async()=>reply({embeddings:[[1,2]]})});
  assert.deepEqual(await embed("text"),[1,2]);
});
test("feedback is explicit, scoped, and persistent",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-feedback-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,"repo"),storageDirectory=path.join(dir,"cache");await fs.mkdir(root);
  const feedback={head:"a".repeat(40),path:"src/a.js",outcome:"false-positive",note:"Intentional behavior"};
  await assert.rejects(recordFeedback({root,storageDirectory,feedback,confirm:async()=>false}),/approval/);
  await recordFeedback({root,storageDirectory,feedback,confirm:async()=>true});
  assert.deepEqual(await relevantFeedback({root,storageDirectory,paths:["src/a.js"]}),[feedback]);
  assert.deepEqual(await relevantFeedback({root,storageDirectory,paths:["src/b.js"]}),[]);
});
test("independent verifier filters speculative findings and fails closed on malformed answers",async()=>{
  const index={head:"a",base:"b",patch:async()=>({patch:"+line",lines:new Set(["RIGHT:1"])}),read:async()=>({text:"line"})};
  const findings=[{path:"a.js",side:"RIGHT",line:1,body:"speculative"},{path:"a.js",side:"RIGHT",line:1,body:"confirmed"}];
  const result=await verifyFindings({index,findings,runVerifier:async input=>({confirmed:input.round===1,reason:"Independent reasoning",...(input.round===1?{quotes:[{path:"a.js",version:"head",line:1,text:"line"}]}:{})})});
  assert.deepEqual(result.verified,[findings[1]]);assert.equal(result.rejected.length,1);
  await assert.rejects(verifyFindings({index,findings,runVerifier:async()=>({confirmed:"yes"})}),/Invalid/);
});
