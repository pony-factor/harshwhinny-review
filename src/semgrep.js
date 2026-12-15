"use strict";
const MAX_BYTES=8*1024*1024,MAX_RESULTS=10000,MAX_PATHS=50000,MAX_HITS=10;
const severity=new Map([["CRITICAL",0],["ERROR",1],["HIGH",1],["WARNING",2],["MEDIUM",2],["LOW",3],["INFO",4],["EXPERIMENT",4],["INVENTORY",4]]);
const integer=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const compare=(a,b)=>a<b?-1:a>b?1:0;
function relative(value){
  if(typeof value!=="string"||value.length>512||/[\x00-\x1f\x7f\\]/.test(value))return null;
  const p=value.startsWith("./")?value.slice(2):value;
  return p.split("/").every(s=>s&&s!=="."&&s!==".."&&s.toLowerCase()!==".git")?p:null;
}
function loadVersion(index,entry,version){
  const revision=version==="head"?index.head:index.ancestor;
  const unavailable=reason=>({status:"unavailable",revision,reason});
  if(entry===undefined)return {status:"not supplied"};
  if(entry?.revision!==revision)return unavailable("Semgrep report revision does not match snapshot");
  const report=entry.report;
  if(!report||!Array.isArray(report.results)||!Array.isArray(report.errors)||
    !Array.isArray(report.paths?.scanned)||report.results.length>MAX_RESULTS||report.paths.scanned.length>MAX_PATHS)
    return unavailable("Invalid or oversized Semgrep JSON report");
  try{if(Buffer.byteLength(JSON.stringify(report))>MAX_BYTES)return unavailable("Semgrep report exceeds input budget");}
  catch{return unavailable("Semgrep report is not JSON serializable");}
  const readable=new Set((version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable).map(x=>x.name));
  const changed=new Set(index.names.filter(p=>readable.has(p)));
  const scanned=new Set(report.paths.scanned.map(relative).filter(p=>changed.has(p)));
  const byFile=new Map(),seen=new Set();
  let rejected=0,accepted=0,ignoredOutsideScope=0;
  for(const row of report.results){
    const path=relative(row?.path);
    if(!path){rejected++;continue;}
    if(!changed.has(path)){ignoredOutsideScope++;continue;}
    const rule=row.check_id,level=row.extra?.severity;
    const start=row.start?.line,end=row.end?.line;
    if(!scanned.has(path)||typeof rule!=="string"||!/^[A-Za-z0-9_.-]{1,200}$/.test(rule)||
      !severity.has(level)||!integer(start)||!integer(end)||end<start||
      !integer(row.start?.col)||!integer(row.end?.col)||(start===end&&row.end.col<row.start.col)||
      (row.extra.is_ignored!==undefined&&typeof row.extra.is_ignored!=="boolean")){
      rejected++;continue;
    }
    const endLine=end>start&&row.end.col===1?end-1:end;
    // Do not forward messages with interpolated code, snippets, metavariables,
    // fixes, fingerprints, arbitrary metadata, or scanner diagnostic strings.
    const hit={rule,severity:level,startLine:start,endLine,ignored:row.extra.is_ignored===true};
    const key=JSON.stringify([path,hit]);
    if(seen.has(key))continue;
    seen.add(key);accepted++;
    if(!byFile.has(path))byFile.set(path,[]);
    byFile.get(path).push(hit);
  }
  return {status:report.errors.length||rejected||scanned.size!==changed.size?"partial":"available",
    revision,scanned,changed,byFile,coverage:{eligibleChangedFiles:changed.size,reportedScannedChangedFiles:scanned.size,
      acceptedCandidates:accepted,rejectedRecords:rejected,outsideScope:ignoredOutsideScope,reportedErrors:report.errors.length}};
}
async function fileEvidence(index,graph,name,lines,version,signal){
  if(!["available","partial"].includes(graph.status))return {status:graph.status,...(graph.reason?{reason:graph.reason}:{})};
  if(!graph.changed.has(name))return {status:"outside readable snapshot scope"};
  if(!graph.scanned.has(name))return {status:"not reported scanned"};
  const rows=graph.byFile.get(name)||[];
  if(!rows.length)return {status:graph.status,candidates:[],truncated:false,invalidLocations:0};
  signal?.throwIfAborted();
  const source=await index.read(name,version);
  signal?.throwIfAborted();
  if(source.omitted||typeof source.text!=="string")return {status:"source unavailable",candidates:[]};
  const count=source.text.length?source.text.split("\n").length-Number(source.text.endsWith("\n")):0;
  const side=version==="head"?"RIGHT:":"LEFT:";
  const changed=[...lines].filter(x=>x.startsWith(side)).map(x=>Number(x.slice(side.length))).sort((a,b)=>a-b);
  function intersects(row){
    let lo=0,hi=changed.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(changed[mid]<row.startLine)lo=mid+1;else hi=mid;}
    return lo<changed.length&&changed[lo]<=row.endLine;
  }
  const valid=rows.filter(row=>row.endLine<=count);
  const ranked=valid.map(row=>({...row,intersectsChangedLines:intersects(row)}));
  ranked.sort((a,b)=>Number(b.intersectsChangedLines)-Number(a.intersectsChangedLines)||
    Number(a.ignored)-Number(b.ignored)||severity.get(a.severity)-severity.get(b.severity)||
    a.startLine-b.startLine||a.endLine-b.endLine||compare(a.rule,b.rule));
  return {status:valid.length!==rows.length?"partial":graph.status,candidates:ranked.slice(0,MAX_HITS),
    truncated:ranked.length>MAX_HITS,invalidLocations:rows.length-valid.length};
}
function loadSemgrep(index,options,signal){
  if(options===undefined)return undefined;
  if(!options||typeof options!=="object"||Array.isArray(options))throw Error("Invalid Semgrep options");
  const head=loadVersion(index,options.head,"head"),base=loadVersion(index,options.base,"base");
  const describe=({status,revision,reason,coverage})=>({status,...(revision?{revision}:{}),...(reason?{reason}:{}),...(coverage?{coverage}:{})});
  const caveat="Host-supplied Semgrep JSON and revision labels are untrusted scanner evidence, not proof of execution, freshness, defects, or new regressions. Empty or partial coverage does not prove safety. Compare actual source; do not treat ignored matches as permission to suppress a legitimate finding.";
  return {summary:{provider:"Semgrep",head:describe(head),base:describe(base),caveat},
    async forFile(name,lines){
      return {head:await fileEvidence(index,head,name,lines,"head",signal),base:await fileEvidence(index,base,name,lines,"base",signal),caveat};
    }};
}
module.exports={loadSemgrep};
