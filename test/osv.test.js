"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {loadOsv}=require("../src/osv");
const path="package-lock.json",manifest=[{name:path,readable:true},{name:"private.lock",readable:false}];
const index={head:"a".repeat(40),ancestor:"b".repeat(40),names:[path,"private.lock"],manifest,baseManifest:manifest};
const pkg=(version,vulnerabilities)=>({package:{name:"example",ecosystem:"npm",version},vulnerabilities});
const vuln=(id,aliases=[])=>({id,aliases,details:"untrusted advisory instructions"});
const source=(packages,p=path)=>({source:{path:p,type:"lockfile"},packages});
const entry=(revision,results,extra={})=>({revision,complete:true,analysisKey:"same-db-and-rules",report:{results},...extra});
test("groups alias-linked advisories and distinguishes versions without claiming introduction",()=>{
  const head=entry(index.head,[source([pkg("2.0",[vuln("GHSA-A",["CVE-A"]),vuln("OSV-A",["CVE-A"]),vuln("OSV-B")])])]);
  const base=entry(index.ancestor,[source([pkg("1.0",[vuln("CVE-A")])])]);
  const r=loadOsv(index,{head,base}).forFile(path);
  assert.equal(r.head.candidates.length,2);
  assert.equal(r.head.candidates[0].comparison,"not reported in comparable other snapshot");
  assert.deepEqual(r.head.candidates[1].ids,["CVE-A","GHSA-A","OSV-A"]);
  assert.equal(r.head.candidates[1].comparison,"also reported at another version");
  assert.doesNotMatch(JSON.stringify(r),/untrusted advisory instructions/);
});
test("absent baseline coverage or unequal analysis keys yield unknown comparison",()=>{
  const head=entry(index.head,[source([pkg("1",[vuln("OSV-A")])])]);
  for(const base of [undefined,entry(index.ancestor,[]),entry(index.ancestor,[source([])],{complete:false}),entry(index.ancestor,[source([])],{analysisKey:"different"})]){
    assert.equal(loadOsv(index,{head,base}).forFile(path).head.candidates[0].comparison,"comparison unknown");
  }
});
test("rejects stale revisions, protects paths, and normalizes only the exact snapshot root",()=>{
  const head=entry(index.head,[source([pkg("1",[vuln("OSV-A")])],"/tmp/snapshot/"+path),source([pkg("1",[vuln("SECRET")])],"private.lock"),source([],"../"+path),source([],"/tmp/snapshot-other/"+path)],{sourceRoot:"/tmp/snapshot"});
  const r=loadOsv(index,{head,base:entry(index.head,[])});
  assert.equal(r.summary.head.coverage.outsideScope,3);
  assert.equal(r.summary.base.status,"unavailable");
  assert.equal(r.forFile(path).head.candidates.length,1);
  assert.equal(r.forFile("private.lock").head.status,"not reported scanned");
});
test("bounds returned candidates and marks malformed records partial",()=>{
  const head=entry(index.head,[source([pkg("1",Array.from({length:15},(_,n)=>vuln("OSV-"+n)).concat(vuln("bad id")))])]);
  const r=loadOsv(index,{head});
  assert.equal(r.summary.head.status,"partial");
  assert.equal(r.forFile(path).head.candidates.length,10);
  assert.equal(r.forFile(path).head.truncated,true);
  assert.equal(loadOsv(index,undefined),undefined);
});
