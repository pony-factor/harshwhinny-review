"use strict";
// SCIP JSON or binary input is optional host-supplied evidence.
const {decodeScip}=require("./scip-binary");
const MAX_BYTES=32*1024*1024,MAX_DOCS=10000,MAX_RECORDS=200000,MAX_HITS=12,MAX_PER_SYMBOL=48,MAX_DEFS=24;
const TEST=/(?:^|\/)(?:tests?|specs?|__tests__|e2e)(?:\/|$)|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i;
const field=(o,camel,snake)=>o?.[camel]??o?.[snake];
const validInt=x=>Number.isSafeInteger(x)&&x>=0&&x<=2147483647;
function safePath(p){
  return typeof p==="string"&&p.length>0&&p.length<=512&&!/[\x00-\x1f\x7f\\]/.test(p)&&p.split("/").every(x=>x&&x!=="."&&x!==".."&&x.toLowerCase()!==".git");
}
function globalSymbol(s){
  return typeof s==="string"&&s.length<=1024&&s.includes(" ")&&!s.startsWith("local ")&&!/[\x00-\x1f\x7f]/.test(s);
}
function span(o,enclosing=false){
  const single=enclosing?field(o,"singleLineEnclosingRange","single_line_enclosing_range"):field(o,"singleLineRange","single_line_range");
  const multi=enclosing?field(o,"multiLineEnclosingRange","multi_line_enclosing_range"):field(o,"multiLineRange","multi_line_range");
  let r;
  if(single!==undefined){
    if(!single||typeof single!=="object")return null;
    r=[single.line??0,field(single,"startCharacter","start_character")??0,field(single,"endCharacter","end_character")??0];
  }else if(multi!==undefined){
    if(!multi||typeof multi!=="object")return null;
    r=[field(multi,"startLine","start_line")??0,field(multi,"startCharacter","start_character")??0,field(multi,"endLine","end_line")??0,field(multi,"endCharacter","end_character")??0];
  }else r=enclosing?field(o,"enclosingRange","enclosing_range"):o?.range;
  if(!Array.isArray(r)||![3,4].includes(r.length)||!r.every(validInt))return null;
  const [sl,sc,el,ec]=r.length===3?[r[0],r[1],r[0],r[2]]:r;
  if(el<sl||(el===sl&&ec<sc))return null;
  // SCIP ranges are zero-based and half-open. An end at column zero
  // of a later line does not include that line.
  return {start:sl+1,end:el>sl&&ec===0?el:el+1};
}
function unavailable(revision,reason){return {status:"unavailable",revision,reason};}
function loadVersion(index,entry,version){
  const revision=version==="head"?index.head:index.ancestor;
  if(entry===undefined)return {status:"not supplied"};
  if(entry?.revision!==revision)return unavailable(revision,"SCIP export revision does not match snapshot");
  let data=entry.index;
  if(entry.binary!==undefined){
    if(data!==undefined)return unavailable(revision,"Ambiguous SCIP input");
    try{data=decodeScip(entry.binary);}catch{return unavailable(revision,"Invalid or oversized SCIP binary");}
  }
  if(!data||!Array.isArray(data.documents)||data.documents.length>MAX_DOCS)return unavailable(revision,"Invalid or oversized SCIP index");
  try{if(Buffer.byteLength(JSON.stringify(data))>MAX_BYTES)return unavailable(revision,"SCIP index exceeds byte budget");}
  catch{return unavailable(revision,"SCIP index is not JSON serializable");}
  const allowed=new Set((version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable).map(x=>x.name));
  const changed=new Set(index.names),docs=new Map(),duplicates=new Set();
  let rejectedDocuments=0,invalidRecords=0,records=0,truncated=false;
  for(const doc of data.documents){
    const p=field(doc,"relativePath","relative_path");
    if(!safePath(p)||!allowed.has(p)||!Array.isArray(doc.occurrences??[])||!Array.isArray(doc.symbols??[])){rejectedDocuments++;continue;}
    if(docs.has(p)||duplicates.has(p)){docs.delete(p);duplicates.add(p);rejectedDocuments++;continue;}
    docs.set(p,doc);
  }
  // Definitions on changed paths first; never join file-local symbol IDs.
  const definitions=new Map(),byFile=new Map(),refs=new Map(),implementations=new Map(),allDefs=new Map();
  const ordered=[...docs].sort((a,b)=>Number(changed.has(b[0]))-Number(changed.has(a[0]))||(a[0]<b[0]?-1:a[0]>b[0]?1:0));
  for(const [p,doc] of ordered){
    if(truncated)break;
    for(const o of doc.occurrences??[]){
      if(++records>MAX_RECORDS){truncated=true;break;}
      const roles=field(o,"symbolRoles","symbol_roles")??0;
      if(!validInt(roles)){invalidRecords++;continue;}
      if(!(roles&1))continue;
      if(!globalSymbol(o?.symbol))continue;
      const location=span(o);if(!location){invalidRecords++;continue;}
      const enclosing=span(o,true);
      const site={path:p,line:location.start,scope:enclosing&&enclosing.start<=location.start&&enclosing.end>=location.end?enclosing:location};
      if(!allDefs.has(o.symbol))allDefs.set(o.symbol,site);
      // An implementation's actual declaration is used for navigation.
      if(!changed.has(p))continue;
      if(!byFile.has(p))byFile.set(p,new Map());
      const group=byFile.get(p);
      if(!group.has(o.symbol))group.set(o.symbol,[]);
      group.get(o.symbol).push(site);
      definitions.set(o.symbol,true);
    }
  }
  // A shared symbol ID is meaningful only within this one index/revision.
  let relationshipRecords=0,referenceRecords=0;
  function add(map,symbol,site){
    if(!map.has(symbol))map.set(symbol,{sites:[],count:0});
    const bucket=map.get(symbol);bucket.count++;
    if(bucket.sites.length<MAX_PER_SYMBOL)bucket.sites.push(site);
  }
  let referenceTruncated=false;
  outer:for(const [p,doc] of ordered){
    for(const o of doc.occurrences??[]){
      if(++referenceRecords>MAX_RECORDS){referenceTruncated=true;break outer;}
      if(!definitions.has(o?.symbol))continue;
      const roles=field(o,"symbolRoles","symbol_roles")??0;
      if(!validInt(roles)||(roles&1))continue;
      const loc=span(o);if(!loc){invalidRecords++;continue;}
      add(refs,o.symbol,{path:p,line:loc.start,test:Boolean(roles&32)||TEST.test(p),kind:"reference",import:Boolean(roles&2)});
    }
    for(const s of doc.symbols??[]){
      if(++relationshipRecords>MAX_RECORDS){referenceTruncated=true;break outer;}
      if(!globalSymbol(s?.symbol)||!Array.isArray(s.relationships))continue;
      const own=allDefs.get(s.symbol);
      if(!own||own.path!==p)continue;
      for(const rel of s.relationships){
        if(++relationshipRecords>MAX_RECORDS){referenceTruncated=true;break outer;}
        if(field(rel,"isImplementation","is_implementation")===true&&definitions.has(rel?.symbol)&&rel.symbol!==s.symbol)
          add(implementations,rel.symbol,{path:p,line:own.line,test:TEST.test(p),kind:"implementation"});
      }
    }
  }
  return {status:"available",revision,docs,byFile,refs,implementations,coverage:{indexedDocuments:docs.size,readableFiles:allowed.size,rejectedDocuments,invalidRecords,definitions:definitions.size,truncated:truncated||referenceTruncated}};
}
function forFile(graph,p,changedLines,side){
  if(graph.status!=="available")return {status:graph.status,...(graph.reason?{reason:graph.reason}:{})};
  if(!graph.docs.has(p))return {status:"not indexed"};
  const changed=[...changedLines].filter(x=>x.startsWith(side+":")).map(x=>Number(x.split(":")[1])).sort((a,b)=>a-b);
  // Binary search avoids scanning a large diff for every definition.
  const overlaps=scope=>{
    let lo=0,hi=changed.length;
    while(lo<hi){const m=(lo+hi)>>1;if(changed[m]<scope.start)lo=m+1;else hi=m;}
    return lo<changed.length&&changed[lo]<=scope.end;
  };
  const groups=[...(graph.byFile.get(p)||[])].map(([symbol,sites])=>({symbol,site:sites[0],changed:sites.some(x=>overlaps(x.scope))}));
  groups.sort((a,b)=>Number(b.changed)-Number(a.changed)||a.site.line-b.site.line||(a.symbol<b.symbol?-1:a.symbol>b.symbol?1:0));
  const selected=groups.slice(0,MAX_DEFS),hits=[],seen=new Set();
  let truncated=graph.coverage.truncated||selected.length<groups.length;
  for(const g of selected){
    for(const bucket of [graph.implementations.get(g.symbol),graph.refs.get(g.symbol)]){
      if(!bucket)continue;
      truncated||=bucket.count>bucket.sites.length;
      for(const site of bucket.sites){
        if(site.path===p)continue;
        const key=JSON.stringify([site.path,site.line,site.kind,g.site.line]);
        if(seen.has(key))continue;seen.add(key);
        if(hits.length>=MAX_HITS){truncated=true;continue;}
        hits.push({...site,definitionLine:g.site.line,definitionChanged:g.changed});
      }
    }
  }
  return {status:"available",definitions:groups.length,changedDefinitions:groups.filter(x=>x.changed).length,affected:hits,truncated};
}
function loadScip(index,options){
  if(options===undefined)return undefined;
  if(!options||typeof options!=="object"||Array.isArray(options))throw Error("Invalid SCIP options");
  const head=loadVersion(index,options.head,"head"),base=loadVersion(index,options.base,"base");
  const describe=({status,revision,reason,coverage})=>({status,...(revision?{revision}:{}),...(reason?{reason}:{}),...(coverage?{coverage}:{})});
  const caveat="SCIP indexer-reported references and direct implementations, not necessarily calls or proof of a defect. Host-supplied revision labels are attestations, not cryptographic proof. Coverage may be incomplete.";
  return {summary:{provider:"SCIP",head:describe(head),base:describe(base),caveat},
    forFile:(p,lines)=>({head:forFile(head,p,lines,"RIGHT"),base:forFile(base,p,lines,"LEFT"),caveat})};
}
module.exports={loadScip,span};
