"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {findingMetadata,prioritizeFindings,findingPrefix}=require("../src/finding-quality");
const {findingsFor}=require("../src");
const {publishReview}=require("../src/publish");
const base={path:"a.js",side:"RIGHT",line:2,body:"This call fails when the input is null."};
test("validates optional severity and confidence without requiring new fields",()=>{
  assert.deepEqual(findingMetadata(base),{});
  for(const metadata of [{severity:"critical"},{confidence:NaN},{confidence:Infinity},{confidence:"0.9"},{confidence:-0.1},{confidence:1.1}])assert.throws(()=>findingMetadata({...base,...metadata}),/Invalid finding/);
  const finding={...base,severity:"warning",confidence:0.8};
  assert.deepEqual(findingsFor({findings:[finding],notes:""},{name:"a.js",lines:new Set(["RIGHT:2"])}),[finding]);
  assert.equal(findingPrefix(base),"");
  assert.match(findingPrefix(finding),/warning.*80%/);
});
test("keeps consequential, legacy, and verified findings; defers only unverified minor low confidence",()=>{
  const warning={...base,severity:"warning",confidence:0.1};
  const blocker={...base,line:3,severity:"blocker",confidence:0};
  const minor={...base,line:4,severity:"suggestion",confidence:0.59};
  const boundary={...base,line:5,severity:"nitpick",confidence:0.6};
  const input=[minor,warning,base,boundary,blocker];
  const result=prioritizeFindings(input);
  assert.deepEqual(result.selected,[blocker,warning,base,boundary]);
  assert.deepEqual(result.deferred,[minor]);
  assert.ok(prioritizeFindings(input,{verified:true}).selected.includes(minor));
});
test("deduplicates only identical anchors and equivalent text without merging distinct fixes",()=>{
  const a={...base,severity:"warning",confidence:0.8,suggestion:"fix();"};
  const duplicate={...a,body:"This call  fails when the input is null.",confidence:0.7};
  const differentFix={...a,suggestion:"other();"};
  const otherLine={...a,line:3};
  const negated={...a,body:"This call does not fail when the input is null."};
  const result=prioritizeFindings([duplicate,a,differentFix,otherLine,negated]);
  assert.equal(result.duplicates.length,1);
  assert.equal(result.duplicates[0].duplicateOf,a);
  assert.deepEqual(result.selected,[a,differentFix,otherLine,negated]);
});
test("publication labels selected findings and discloses local triage without publishing deferred bodies",async()=>{
  const head="a".repeat(40),baseSha="b".repeat(40);
  const review={complete:true,head,base:baseSha,summary:"Summary",reviewed:1,total:1,omitted:[],findings:[{...base,severity:"warning",confidence:0.9}],findingQuality:{duplicates:[],deferred:[{...base,body:"Local only"}]}};
  let posted;
  const request=async(route,options)=>{if(options){posted=options.body;return {id:1};}if(route.includes("?"))return [];return {state:"open",head:{sha:head},base:{sha:baseSha}};};
  await publishReview({request,repository:"owner/repo",number:1,review});
  assert.match(posted.comments[0].body,/warning.*90%/);
  assert.match(posted.body,/1 low-confidence minor/);
  assert.doesNotMatch(JSON.stringify(posted),/Local only/);
});
