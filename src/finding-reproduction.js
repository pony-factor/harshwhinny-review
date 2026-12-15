"use strict";
const {createHash}=require("node:crypto");
const {runIsolatedCheck}=require("./sandbox");
const MAX_PROBES=2, MAX_SOURCE=12000;
function hash(text){return createHash("sha256").update(text).digest("hex");}
function findingId(f){return hash(JSON.stringify([f.path,f.side,f.line,f.body]));}
function tail(text){return Buffer.from(text).subarray(-3000).toString("utf8");}
function lines(file,line){
  if(typeof file.text!=="string")return {omitted:file.omitted};
  const all=file.text.split("\n"),start=Math.max(1,line-35);
  return {startLine:start,text:all.slice(start-1,line+35).join("\n").slice(0,10000)};
}
function classify(before,after){
  if(before.length!==2||after.length!==2)return "inconclusive";
  if(before.every(x=>x.status==="passed")&&after.every(x=>x.status==="assertion-failed"))return "assertion-regression-reproduced";
  if([...before,...after].every(x=>x.status==="passed"))return "no-failure-reproduced";
  if([...before,...after].every(x=>x.status==="assertion-failed"))return "assertion-fails-on-both";
  if(before.every(x=>x.status==="assertion-failed")&&after.every(x=>x.status==="passed"))return "assertion-failure-resolved";
  return "inconclusive";
}
async function reproduceFindings({index,findings,generate,approve,signal,execute=runIsolatedCheck}){
  if(typeof approve!=="function"||typeof generate!=="function")throw Error("Explicit regression probe approval and generator required");
  const results=[];
  for(const finding of findings.slice(0,MAX_PROBES)){
    signal?.throwIfAborted();await index.assertCurrent();
    const item={findingId:findingId(finding),path:finding.path,line:finding.line,side:finding.side,
      head:index.head,ancestor:index.ancestor,before:[],after:[]};
    const change=await index.patch(finding.path);
    if(change.omitted||!change.lines.has(finding.side+":"+finding.line)){
      results.push({...item,status:"unavailable",classification:"inconclusive"});continue;
    }
    let answer;
    try{
      answer=await generate({finding,patch:change.patch,
        before:lines(await index.read(finding.path,"base"),finding.line),
        after:lines(await index.read(finding.path,"head"),finding.line),head:index.head,ancestor:index.ancestor});
    }catch(error){signal?.throwIfAborted();results.push({...item,status:"unavailable",classification:"inconclusive"});continue;}
    if(!answer||typeof answer.probe!=="string"||!answer.probe.trim()||Buffer.byteLength(answer.probe)>MAX_SOURCE||
      typeof answer.description!=="string"||!answer.description.trim()||answer.description.length>500){
      results.push({...item,status:"no-probe",classification:"inconclusive"});continue;
    }
    const probe=answer.probe,probeHash=hash(probe);
    const proposal={...item,probeHash,description:answer.description,probe};
    if(await approve({...proposal,warning:"Execute this exact generated Node.js probe four times in disposable offline containers; no host checkout or credentials are mounted. Inspect the code before approving."})!==true){
      results.push({...proposal,status:"skipped",classification:"inconclusive"});continue;
    }
    async function run(head){
      signal?.throwIfAborted();await index.assertCurrent();
      try{
        const out=await execute({root:index.root,head,check:"probe",probe,signal});
        const log=[out.stdout,out.stderr].filter(Boolean).join("\n");
        return {status:/(?:^|\n)HARSHWHINNY_PROBE:PASS(?:\n|$)/.test(out.stdout||"")?"passed":"unavailable",output:tail(log)};
      }catch(error){
        signal?.throwIfAborted();
        const log=[error.stdout,error.stderr].filter(Boolean).join("\n");
        return {status:error.code===42&&/(?:^|\n)HARSHWHINNY_PROBE:ASSERTION(?:\n|$)/.test(error.stdout||"")?"assertion-failed":"unavailable",output:tail(log)};
      }
    }
    // Same code in fresh containers; repeat each side to distinguish obvious
    // nondeterminism. Setup errors, crashes, and timeouts are not assertions.
    const before=[await run(index.ancestor),await run(index.ancestor)];
    const after=[await run(index.head),await run(index.head)];
    results.push({...proposal,before,after,status:"executed",classification:classify(before,after)});
  }
  await index.assertCurrent();
  return results;
}
function normalizeFindingReproductions(items,{head,ancestor,findings}){
  if(!Array.isArray(items)||items.length>MAX_PROBES)throw Error("Invalid finding reproduction evidence");
  const ids=new Map(findings.map(f=>[findingId(f),f])),seen=new Set();
  return items.map(item=>{
    const f=ids.get(item?.findingId);
    if(!f||seen.has(item.findingId)||item.path!==f.path||item.line!==f.line||item.side!==f.side||
      item.head!==head||item.ancestor!==ancestor||!["executed","skipped","no-probe","unavailable"].includes(item.status))throw Error("Finding reproduction does not match review");
    seen.add(item.findingId);
    const normalize=side=>{
      if(!Array.isArray(side)||side.length!==(item.status==="executed"?2:0))throw Error("Invalid probe runs");
      return side.map(x=>{
        if(!["passed","assertion-failed","unavailable"].includes(x?.status)||typeof x.output!=="string")throw Error("Invalid probe outcome");
        return {status:x.status,output:tail(x.output)};
      });
    };
    const before=normalize(item.before),after=normalize(item.after);
    if(["executed","skipped"].includes(item.status)&&(typeof item.probe!=="string"||Buffer.byteLength(item.probe)>MAX_SOURCE||hash(item.probe)!==item.probeHash||
      typeof item.description!=="string"||item.description.length>500))throw Error("Invalid probe identity");
    return {findingId:item.findingId,path:f.path,line:f.line,side:f.side,head,ancestor,status:item.status,
      ...(item.probeHash?{probeHash:item.probeHash,description:item.description,probe:item.probe}:{}),
      before,after,classification:classify(before,after)};
  });
}
function compactFindingReproductions(items){
  return items.map(({probe,before,after,...item})=>({...item,before:before.map(x=>x.status),after:after.map(x=>x.status)}));
}
module.exports={reproduceFindings,normalizeFindingReproductions,compactFindingReproductions};
