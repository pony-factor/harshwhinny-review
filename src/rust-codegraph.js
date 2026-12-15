"use strict";
// Consume crowbett/codegraph's refs --json envelope, not the similarly
// named TypeScript library. No execution, database access or filesystem discovery.
const MAX_BYTES=8*1024*1024,MAX_RESPONSES=128,MAX_REFS=200,MAX_HITS=12,MAX_READS=512;
const rank=new Map([["exact",0],["likely",1],["name_only",2]]);
const kinds=new Set(["call","ref","impl","inherit"]);
const integer=n=>Number.isSafeInteger(n)&&n>=1&&n<=2147483647;
const safe=p=>typeof p==="string"&&p.length>0&&p.length<=512&&!/[\x00-\x1f\x7f\\]/.test(p)&&p.split("/").every(x=>x&&x!=="."&&x!==".."&&x.toLowerCase()!==".git");
const testPath=/(?:^|\/)(?:tests?|specs?|__tests__|e2e)(?:\/|$)|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i;
const compare=(a,b)=>a<b?-1:a>b?1:0;
function relative(file,root){
  if(typeof file!=="string"||!file.startsWith(root+"/"))return null;
  const p=file.slice(root.length+1);
  return safe(p)?p:null;
}
const unavailable=(revision,reason)=>({status:"unavailable",revision,reason});
async function loadVersion(index,entry,version,signal){
  if(entry===undefined)return {status:"not supplied"};
  const revision=version==="head"?index.head:index.ancestor;
  if(entry?.revision!==revision)return unavailable(revision,"Reference export revision does not match snapshot");
  const root=entry.sourceRoot;
  // Upstream emits absolute paths with forward slashes, including on Windows.
  // Require the host's exact root, not a suffix or case-folded match.
  if(typeof root!=="string"||root.length>1024||!(/^(?:\/|[A-Za-z]:\/)/.test(root))||
    /[\x00-\x1f\x7f\\]/.test(root)||root.endsWith("/")||root.split("/").slice(1).some(x=>!x||x==="."||x===".."))
    return unavailable(revision,"Invalid reference export root");
  if(!Array.isArray(entry.responses)||entry.responses.length>MAX_RESPONSES)return unavailable(revision,"Invalid or oversized reference export");
  try{if(Buffer.byteLength(JSON.stringify(entry.responses))>MAX_BYTES)return unavailable(revision,"Reference export exceeds byte budget");}
  catch{return unavailable(revision,"Reference export is not JSON serializable");}
  const allowed=new Set((version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable).map(x=>x.name));
  const changed=new Set(index.names),counts=new Map(),byFile=new Map();
  let accepted=0,rejected=0,rejectedSites=0,truncated=false,reads=0;
  async function lineCount(p){
    if(!allowed.has(p))return 0;
    if(counts.has(p))return counts.get(p);
    if(reads>=MAX_READS){truncated=true;return 0;}
    signal?.throwIfAborted();reads++;
    const source=await index.read(p,version);
    const n=!source.omitted&&typeof source.text==="string"?source.text.split("\n").length:0;
    counts.set(p,n);return n;
  }
  for(const envelope of entry.responses){
    signal?.throwIfAborted();
    const data=envelope?.data;
    if(envelope?.ok!==true||!Array.isArray(data?.targets)||data.targets.length!==1||
      !Array.isArray(data.refs)||data.refs.length>MAX_REFS||!Number.isSafeInteger(data.total)||data.total<data.refs.length){rejected++;continue;}
    const target=data.targets[0],p=relative(target?.file,root);
    if(!changed.has(p)||!integer(target?.line)||!integer(target?.end_line)||target.end_line<target.line||
      target.end_line>await lineCount(p)){rejected++;continue;}
    const sites=[];
    for(const ref of data.refs){
      const file=relative(ref?.file,root);
      if(!allowed.has(file)||!integer(ref?.line)||!kinds.has(ref.kind)||!rank.has(ref.confidence)||
        ref.note!==undefined||ref.line>await lineCount(file)){rejectedSites++;continue;}
      if(file===p)continue;
      sites.push({path:file,line:ref.line,kind:ref.kind,confidence:ref.confidence,test:testPath.test(file)});
    }
    if(!byFile.has(p))byFile.set(p,[]);
    byFile.get(p).push({line:target.line,endLine:target.end_line,sites,truncated:data.total>data.refs.length});
    accepted++;
    truncated||=data.total>data.refs.length;
  }
  return {status:"available",revision,byFile,coverage:{acceptedResponses:accepted,rejectedResponses:rejected,rejectedSites,checkedFiles:reads,truncated}};
}
function forFile(graph,p,lines,side){
  if(graph.status!=="available")return {status:graph.status,...(graph.reason?{reason:graph.reason}:{})};
  if(!graph.byFile.has(p))return {status:"not supplied"};
  const changed=[...lines].filter(x=>x.startsWith(side+":")).map(x=>Number(x.slice(side.length+1))).sort((a,b)=>a-b);
  const overlaps=group=>{
    let lo=0,hi=changed.length;
    while(lo<hi){const m=(lo+hi)>>1;if(changed[m]<group.line)lo=m+1;else hi=m;}
    return lo<changed.length&&changed[lo]<=group.endLine;
  };
  const groups=graph.byFile.get(p),candidates=[];
  for(const group of groups){
    const definitionChanged=overlaps(group);
    for(const site of group.sites)candidates.push({...site,definitionLine:group.line,definitionChanged});
  }
  candidates.sort((a,b)=>Number(b.definitionChanged)-Number(a.definitionChanged)||
    rank.get(a.confidence)-rank.get(b.confidence)||Number(b.test)-Number(a.test)||
    compare(a.path,b.path)||a.line-b.line||compare(a.kind,b.kind));
  const seen=new Set(),hits=[];
  let truncated=graph.coverage.truncated||groups.some(x=>x.truncated);
  for(const hit of candidates){
    const key=JSON.stringify([hit.path,hit.line,hit.kind,hit.definitionLine]);
    if(seen.has(key))continue;seen.add(key);
    if(hits.length>=MAX_HITS){truncated=true;continue;}
    hits.push(hit);
  }
  return {status:"available",affected:hits,truncated};
}
async function loadRustCodegraph(index,options,signal){
  if(options===undefined)return undefined;
  if(!options||typeof options!=="object"||Array.isArray(options))throw Error("Invalid Rust codegraph options");
  const head=await loadVersion(index,options.head,"head",signal),base=await loadVersion(index,options.base,"base",signal);
  const describe=({status,revision,reason,coverage})=>({status,...(revision?{revision}:{}),...(reason?{reason}:{}),...(coverage?{coverage}:{})});
  const caveat="Rust codegraph reports exact, likely and name_only resolution tiers, not proof of correctness. Locations are checked against Git text; the claimed revision and edge semantics are not independently verified. References need not be calls.";
  return {summary:{provider:"crowbett/codegraph",head:describe(head),base:describe(base),caveat},
    forFile:(p,lines)=>({head:forFile(head,p,lines,"RIGHT"),base:forFile(base,p,lines,"LEFT"),caveat})};
}
module.exports={loadRustCodegraph};
