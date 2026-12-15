"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {requireCleanGitleaks,SecretScanBlocked}=require("../src/gitleaks");
const index={head:"a".repeat(40),ancestor:"b".repeat(40)};
const scan=revision=>({revision,scope:"full-snapshot",complete:true,exitCode:0,report:[]});
const clean=()=>({head:scan(index.head),base:scan(index.ancestor)});
test("allows explicitly attested empty reports for both revisions without disclosing report contents",()=>{
  const result=requireCleanGitleaks(index,clean());
  assert.equal(result.status,"host-attested empty reports");
  assert.equal(result.head,index.head);
  assert.equal(result.ancestor,index.ancestor);
  assert.equal(requireCleanGitleaks(index,undefined),undefined);
});
test("blocks any nonempty finding array without copying a secret into an error",()=>{
  for(const version of ["head","base"]){
    const reports=clean();
    reports[version].report=[{RuleID:"test",File:"sensitive.js",Secret:"synthetic-private-secret",Match:"synthetic-private-secret",
      toJSON(){throw Error("report must not be serialized");}}];
    assert.throws(()=>requireCleanGitleaks(index,reports),error=>{
      assert.ok(error instanceof SecretScanBlocked);
      assert.match(error.message,/reported secret candidates/);
      assert.doesNotMatch(error.message,/synthetic-private-secret|sensitive.js/);
      return true;
    });
  }
});
test("fails closed on missing, stale, malformed, failed, or incomplete scans",()=>{
  for(const patch of [{revision:"c".repeat(40)},{report:null},{report:{}},{exitCode:1},{exitCode:2},{complete:false},{scope:"diff-only"}]){
    const reports=clean();Object.assign(reports.head,patch);
    assert.throws(()=>requireCleanGitleaks(index,reports),SecretScanBlocked);
  }
  assert.throws(()=>requireCleanGitleaks(index,{head:scan(index.head)}),SecretScanBlocked);
  assert.throws(()=>requireCleanGitleaks(index,null),SecretScanBlocked);
});
test("rejects related checkouts outside the attested scope and propagates cancellation",()=>{
  assert.throws(()=>requireCleanGitleaks(index,clean(),{relatedCheckouts:[{id:"other"}]}),/outside the attested scan scope/);
  const c=new AbortController();c.abort();
  assert.throws(()=>requireCleanGitleaks(index,clean(),{signal:c.signal}),/aborted/i);
});
