"use strict";
const path=require("node:path");
const MAX_NODES=100000,MAX_EDGES=300000,MAX_BYTES=32*1024*1024;
const MAX_HOPS=3,MAX_HITS=16,MAX_VISITS=2000;
const KINDS=new Set(["CALLS","IMPORTS_FROM","INHERITS","IMPLEMENTS","TESTED_BY","DEPENDS_ON","REFERENCES"]);
const compare=(a,b)=>a<b?-1:a>b?1:0;
const unavailable=reason=>({status:"unavailable",reason});
function relativeFile(value,root){
  if(typeof value!=="string"||!value||value.length>1024||/[\x00-\x1f\x7f\\]/.test(value))return null;
  // Reject aliases and traversal; accept only exact POSIX manifest paths.
  let file=value;
  if(path.posix.isAbsolute(file)){
    if(typeof root!=="string"||!path.posix.isAbsolute(root))return null;
    file=path.posix.relative(root,file);
  }
  if(!file||file.split("/").some(part=>!part||part==="."||part===".."||part.toLowerCase()===".git"))return null;
  return file;
}
function importGraph(index,entry,version){
  if(entry===undefined)return {status:"not supplied"};
  const revision=version==="head"?index.head:index.ancestor;
  if(!entry||entry.revision!==revision)return unavailable("Export revision does not match review snapshot");
  const graph=entry.graph;
  if(!graph||!Array.isArray(graph.nodes)||!Array.isArray(graph.edges)||
    graph.nodes.length>MAX_NODES||graph.edges.length>MAX_EDGES)return unavailable("Invalid or oversized code-review-graph export");
  // Only derive allowlisted fields; no source, absolute paths, raw names,
  // graph metadata, free-form descriptions, or arbitrary files enter prompts.
  const manifest=new Set((version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable).map(x=>x.name));
  const nodes=new Map(),ambiguous=new Set(),files=new Set(),adj=new Map();
  let rejectedNodes=0,rejectedEdges=0,acceptedEdges=0;
  for(const node of graph.nodes){
    const id=node?.qualified_name,file=relativeFile(node?.file_path,entry.sourceRoot);
    if(typeof id!=="string"||!id||id.length>4096||!manifest.has(file)){rejectedNodes++;continue;}
    if(ambiguous.has(id)){rejectedNodes++;continue;}
    if(nodes.has(id)&&nodes.get(id)!==file){nodes.delete(id);ambiguous.add(id);rejectedNodes++;continue;}
    nodes.set(id,file);
  }
  for(const file of nodes.values())files.add(file);
  const seen=new Set();
  for(const edge of graph.edges){
    if(!KINDS.has(edge?.kind)){rejectedEdges++;continue;}
    const source=nodes.get(edge.source),target=nodes.get(edge.target);
    if(!source||!target||source===target){rejectedEdges++;continue;}
    // TESTED_BY points from production code to its test; other accepted
    // relationships point from a consumer to its dependency.
    const dependency=edge.kind==="TESTED_BY"?source:target;
    const dependent=edge.kind==="TESTED_BY"?target:source;
    const key=JSON.stringify([dependency,dependent,edge.kind]);
    if(seen.has(key))continue;
    seen.add(key);acceptedEdges++;
    if(!adj.has(dependency))adj.set(dependency,[]);
    adj.get(dependency).push({path:dependent,kind:edge.kind});
  }
  for(const edges of adj.values())edges.sort((a,b)=>Number(b.kind==="TESTED_BY")-Number(a.kind==="TESTED_BY")||compare(a.path,b.path)||compare(a.kind,b.kind));
  return {status:"available",revision,files,adj,coverage:{indexedFiles:files.size,readableFiles:manifest.size,
    acceptedEdges,rejectedNodes,rejectedEdges,seeded:Boolean(graph.neighbourhood)}};
}
function blastRadius(imported,root){
  if(imported.status!=="available")return {status:imported.status,...(imported.reason?{reason:imported.reason}:{})};
  if(!imported.files.has(root))return {status:"not indexed"};
  const queue=[{path:root,chain:[root],depth:0}],seen=new Set([root]),hits=[];
  let truncated=false,visits=0;
  outer:for(let i=0;i<queue.length;i++){
    const current=queue[i],edges=imported.adj.get(current.path)||[];
    for(const edge of edges){
      if(++visits>MAX_VISITS){truncated=true;break outer;}
      if(seen.has(edge.path))continue;
      if(current.depth>=MAX_HOPS||hits.length>=MAX_HITS){truncated=true;continue;}
      seen.add(edge.path);
      const hit={path:edge.path,via:current.path,kind:edge.kind,depth:current.depth+1,chain:[edge.path,...current.chain]};
      hits.push(hit);queue.push(hit);
    }
  }
  return {status:"available",affected:hits,truncated};
}
function describe(imported){
  if(imported.status!=="available")return {status:imported.status,...(imported.reason?{reason:imported.reason}:{})};
  return {status:imported.status,revision:imported.revision,coverage:imported.coverage};
}
function loadCodeReviewGraph(index,exports){
  if(exports===undefined)return undefined;
  if(!exports||typeof exports!=="object"||Array.isArray(exports))throw Error("Invalid external graph options");
  // The host passes data, never a filename, command, or URL. Bound input
  // before indexing. Revision labels are host attestations, not signatures.
  for(const version of ["head","base"]){
    if(exports[version]!==undefined&&Buffer.byteLength(JSON.stringify(exports[version]))>MAX_BYTES)
      throw Error("External graph export exceeds input budget");
  }
  const head=importGraph(index,exports.head,"head"),base=importGraph(index,exports.base,"base");
  const caveat="Imported code-review-graph relationships are candidate evidence, not independently resolved or proof of a defect. Revision labels are supplied by the trusted host; an export cannot prove its own freshness.";
  return {summary:{provider:"code-review-graph",head:describe(head),base:describe(base),caveat},
    forFile:name=>({provider:"code-review-graph",head:blastRadius(head,name),base:blastRadius(base,name),caveat})};
}
module.exports={loadCodeReviewGraph};
