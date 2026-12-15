"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {findingsFor}=require("../src");
const {publishReview}=require("../src/publish");
const change={name:"a.js",lines:new Set(["LEFT:1","RIGHT:1","RIGHT:2","RIGHT:4"])};
const finding={path:"a.js",side:"RIGHT",startLine:1,line:2,body:"Fix the two statements",suggestion:"fixed();"};
const validate=item=>findingsFor({findings:[item],notes:""},change);
test("multi-line suggestions require every replaced line to be added",()=>{
  assert.deepEqual(validate(finding),[finding]);
  for(const bad of [{startLine:0},{startLine:2},{line:4},{startLine:1.5},{suggestion:undefined},{side:"LEFT",line:1}])
    assert.throws(()=>validate({...finding,...bad}),/Invalid/);
  const single={...finding,startLine:undefined};
  assert.equal(validate(single)[0].startLine,undefined);
});
test("range publication uses GitHub start_line and start_side without changing single-line comments",async()=>{
  const head="a".repeat(40),base="b".repeat(40);
  const review={complete:true,head,base,summary:"Summary",reviewed:1,total:1,omitted:[],findings:[finding,{path:"a.js",side:"RIGHT",line:4,body:"Other"}]};
  let posted;
  const request=async(route,opts)=>{if(opts){posted=opts.body;return {id:1};}if(route.includes("?"))return [];return {state:"open",head:{sha:head},base:{sha:base}};};
  await publishReview({request,repository:"owner/repo",number:1,review});
  assert.equal(posted.comments[0].start_line,1);
  assert.equal(posted.comments[0].start_side,"RIGHT");
  assert.equal(posted.comments[0].line,2);
  assert.match(posted.comments[0].body,/fixed\(\);/);
  assert.equal(posted.comments[1].start_line,undefined);
  await assert.rejects(publishReview({request,repository:"owner/repo",number:1,review:{...review,findings:[{...finding,startLine:2}]}}),/Invalid suggestion range/);
});
