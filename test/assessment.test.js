"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {normalizeAssessment,assessmentMarkdown}=require("../src/assessment");
const {publishReview}=require("../src/publish");
const valid={effort:3,risk:"high",security:"concerns identified",testCoverage:"unknown"};
test("assessment accepts only bounded typed values and supports legacy reports",()=>{
  assert.deepEqual(normalizeAssessment(valid),valid);
  assert.equal(assessmentMarkdown(undefined),"");
  for(const bad of [{effort:0},{effort:6},{effort:"3"},{risk:"safe"},{security:"passed"},{testCoverage:"all passed"}])
    assert.throws(()=>normalizeAssessment({...valid,...bad}),/Invalid review assessment/);
  assert.throws(()=>normalizeAssessment(null),/Invalid review assessment/);
  assert.match(assessmentMarkdown(valid),/3\/5/);
  assert.match(assessmentMarkdown(valid),/not a security audit/);
});
test("publishes assessment separately from recorded check outcomes",async()=>{
  const head="a".repeat(40),base="b".repeat(40);
  const review={complete:true,head,base,summary:"Summary",reviewed:1,total:1,omitted:[],findings:[],assessment:valid};
  const calls=[];
  const request=async(route,options)=>{calls.push(options);if(options)return {id:1};if(route.includes("?"))return [];return {state:"open",head:{sha:head},base:{sha:base}};};
  await publishReview({request,repository:"owner/repo",number:1,review});
  const body=calls.at(-1).body.body;
  assert.match(body,/Change risk: high/);
  assert.match(body,/No local checks supplied/);
  const n=calls.length;
  await assert.rejects(publishReview({request,repository:"owner/repo",number:1,review:{...review,assessment:{...valid,effort:9}}}),/Invalid review assessment/);
  assert.equal(calls.length,n);
});
