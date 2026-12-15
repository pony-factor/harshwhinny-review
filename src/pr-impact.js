"use strict";
const {buildGraph}=require("./graph");
const TEST=/(?:^|\/)(?:tests?|specs?|__tests__|e2e)(?:\/|$)|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i;
const MAX_SYMBOLS=24,MAX_EDGES=24,MAX_AFFECTED=24,MAX_DEPTH=3;
const compare=(a,b)=>a<b?-1:a>b?1:0;
const edgeKey=e=>JSON.stringify([e.from,e.to,e.kind,e.symbol]);
const key=s=>JSON.stringify([s.kind,s.name]);
function groups(symbols){
  const map=new Map();
  for(const s of symbols||[]){const k=key(s);if(!map.has(k))map.set(k,[]);map.get(k).push(s);}
  return map;
}
function locations(symbols){return symbols.slice(0,6).map(({line,startLine,endLine})=>({line,startLine,endLine}));}
function symbolChanges(before,after){
  const old=groups(before),next=groups(after),changes=[];
  for(const k of new Set([...old.keys(),...next.keys()])){
    const a=old.get(k)||[],b=next.get(k)||[],sample=a[0]||b[0];
    const remaining=new Map();
    for(const s of a)remaining.set(s.fingerprint,(remaining.get(s.fingerprint)||0)+1);
    let unmatched=0;
    for(const s of b){const n=remaining.get(s.fingerprint)||0;if(n)remaining.set(s.fingerprint,n-1);else unmatched++;}
    if(a.length===b.length&&!unmatched)continue;
    changes.push({name:sample.name,kind:sample.kind,change:!a.length?"added":!b.length?"removed":"modified",
      before:locations(a),after:locations(b),ambiguous:a.length>1||b.length>1});
  }
  return changes.sort((a,b)=>compare(a.name,b.name)||compare(a.kind,b.kind));
}
function adjacency(edges){
  const incoming=new Map(),outgoing=new Map();
  for(const edge of edges){
    if(!incoming.has(edge.to))incoming.set(edge.to,[]);
    if(!outgoing.has(edge.from))outgoing.set(edge.from,[]);
    incoming.get(edge.to).push(edge);outgoing.get(edge.from).push(edge);
  }
  return {incoming,outgoing};
}
function walk(adj,root,names){
  const affected=new Map(),visited=new Set([root]),queue=[{path:root,chain:[root],depth:0}];
  let truncated=false;
  for(let i=0;i<queue.length;i++){
    const step=queue[i],edges=adj.incoming.get(step.path)||[];
    if(step.depth>=MAX_DEPTH){if(edges.some(e=>!visited.has(e.from)))truncated=true;continue;}
    const ranked=[...edges].sort((a,b)=>Number(names.has(b.symbol))-Number(names.has(a.symbol))||
      Number(b.kind==="candidate call")-Number(a.kind==="candidate call")||
      Number(TEST.test(b.from))-Number(TEST.test(a.from))||compare(a.from,b.from)||compare(a.kind,b.kind));
    for(const edge of ranked){
      if(visited.has(edge.from))continue;
      if(affected.size>=MAX_AFFECTED){truncated=true;continue;}
      visited.add(edge.from);
      const entry={path:edge.from,via:step.path,kind:edge.kind,symbol:edge.symbol,depth:step.depth+1,
        chain:[edge.from,...step.chain],changedSymbol:step.depth===0&&names.has(edge.symbol),test:TEST.test(edge.from)};
      affected.set(edge.from,entry);queue.push({path:edge.from,chain:entry.chain,depth:entry.depth});
    }
  }
  return {affected,truncated};
}
function edgeDifference(before,after){
  const a=new Map(before.map(e=>[edgeKey(e),e])),b=new Map(after.map(e=>[edgeKey(e),e]));
  return {removed:[...a].filter(([k])=>!b.has(k)).map(([,e])=>e),added:[...b].filter(([k])=>!a.has(k)).map(([,e])=>e)};
}
function priority(a,b){
  return Number(b.changedSymbol)-Number(a.changedSymbol)||a.depth-b.depth||
    Number(b.test)-Number(a.test)||compare(a.path,b.path);
}
function analyzeFile(name,baseGraph,headGraph,context){
  const {before,after,baseAdj,headAdj,changedPaths,headPaths,basePaths}=context;
  const a=before.get(name),b=after.get(name);
  const allSymbols=symbolChanges(a?.symbols,b?.symbols);
  // Missing indexed content is not evidence of a removed definition.
  const indexedBefore=!!a||!basePaths.has(name),indexedAfter=!!b||!headPaths.has(name);
  const trustworthy=indexedBefore&&indexedAfter&&!a?.truncated&&!b?.truncated&&!a?.parseErrors&&!b?.parseErrors;
  const changes=trustworthy?allSymbols:allSymbols.filter(s=>s.change==="modified");
  const names=new Set(changes.map(s=>s.name));
  const previous=walk(baseAdj,name,names),current=walk(headAdj,name,names);
  const combined=new Map();
  for(const [version,walked] of [["base",previous],["head",current]]){
    for(const item of walked.affected.values()){
      const existing=combined.get(item.path);
      if(existing){
        existing.versions.push(version);
        if(priority(item,existing)<0)Object.assign(existing,item);
      }else combined.set(item.path,{...item,versions:[version],changedInPr:changedPaths.has(item.path),existsAtHead:headPaths.has(item.path)});
    }
  }
  const ranked=[...combined.values()].sort(priority);
  const diff=edgeDifference([...(baseAdj.incoming.get(name)||[]),...(baseAdj.outgoing.get(name)||[])],
    [...(headAdj.incoming.get(name)||[]),...(headAdj.outgoing.get(name)||[])]);
  return {path:name,change:!basePaths.has(name)?"added":!headPaths.has(name)?"deleted":"modified",
    indexedBefore,indexedAfter,symbolCoverageComplete:trustworthy,
    changedSymbols:changes.slice(0,MAX_SYMBOLS),changedSymbolCount:changes.length,
    affected:ranked.slice(0,MAX_AFFECTED),affectedCount:ranked.length,
    affectedTests:ranked.filter(x=>x.test&&x.existsAtHead).slice(0,12).map(x=>({path:x.path,chain:x.chain,versions:x.versions})),
    changedFileInteractions:ranked.filter(x=>x.changedInPr).slice(0,12).map(x=>({path:x.path,chain:x.chain,versions:x.versions})),
    removedEdges:diff.removed.slice(0,MAX_EDGES),addedEdges:diff.added.slice(0,MAX_EDGES),
    removedEdgeCount:diff.removed.length,addedEdgeCount:diff.added.length,
    truncated:!trustworthy||changes.length>MAX_SYMBOLS||previous.truncated||current.truncated||ranked.length>MAX_AFFECTED||diff.removed.length>MAX_EDGES||diff.added.length>MAX_EDGES};
}
async function analyzePullRequest(index,headGraph,{signal}={}){
  if(headGraph.head!==index.head||headGraph.root!==index.root)throw Error("Impact graph does not match checkout");
  // Reuse the HEAD graph's unchanged blob records. The historical graph is
  // always ephemeral, never embedded or written over the current graph cache.
  const baseGraph=await buildGraph({root:index.root,head:index.ancestor,manifest:index.baseManifest,
    read:name=>index.read(name,"base"),assertCurrent:index.assertCurrent},{previousGraph:headGraph,signal});
  const context={before:new Map(baseGraph.files.map(x=>[x.path,x])),after:new Map(headGraph.files.map(x=>[x.path,x])),
    baseAdj:adjacency(baseGraph.edges),headAdj:adjacency(headGraph.edges),changedPaths:new Set(index.names),
    headPaths:new Set(index.manifest.map(x=>x.name)),basePaths:new Set(index.baseManifest.map(x=>x.name))};
  const byFile=new Map(),affected=new Map(),tests=new Set();
  let changedSymbols=0,removedEdges=0,addedEdges=0,truncated=!!(baseGraph.coverage.truncated||headGraph.coverage.truncated);
  for(const name of index.names){
    signal?.throwIfAborted();
    const item=analyzeFile(name,baseGraph,headGraph,context);
    byFile.set(name,item);
    changedSymbols+=item.changedSymbolCount;removedEdges+=item.removedEdgeCount;addedEdges+=item.addedEdgeCount;
    truncated||=item.truncated;
    for(const hit of item.affected){
      const prior=affected.get(hit.path);
      if(!prior||priority(hit,prior)<0)affected.set(hit.path,{...hit,root:name});
      if(hit.test&&hit.existsAtHead)tests.add(hit.path);
    }
  }
  const ranked=[...affected.values()].sort(priority);
  await index.assertCurrent();
  return {byFile,summary:{head:index.head,ancestor:index.ancestor,changed:index.names.slice(0,100),totalChanged:index.names.length,
    changedSymbols,removedEdgeObservations:removedEdges,addedEdgeObservations:addedEdges,
    affected:ranked.slice(0,60),affectedCount:ranked.length,affectedTests:[...tests].sort(compare).slice(0,30),
    affectedTestCount:tests.size,coverage:{base:baseGraph.coverage,head:headGraph.coverage},
    truncated:truncated||ranked.length>60||tests.size>30||index.names.length>100,
    caveat:"Bounded candidate impact from merge-base and HEAD syntax graphs; edge observations can repeat across changed files. Not compiler-resolved, proof of a defect, or evidence of executed tests."}};
}
// A compact per-file view supplements existing review evidence, rather than
// replacing the inline finding and feedback workflow.
function impactContext(item){
  if(!item)return undefined;
  return {...item,changedSymbols:item.changedSymbols.slice(0,12),
    affected:item.affected.slice(0,8),affectedTests:item.affectedTests.slice(0,5),
    changedFileInteractions:item.changedFileInteractions.slice(0,5),
    removedEdges:item.removedEdges.slice(0,5),addedEdges:item.addedEdges.slice(0,5),
    truncated:item.truncated||item.changedSymbols.length>12||item.affected.length>8||item.affectedTests.length>5||
      item.changedFileInteractions.length>5||item.removedEdges.length>5||item.addedEdges.length>5};
}
function summaryContext(summary){
  return {...summary,affected:summary.affected.slice(0,12),affectedTests:summary.affectedTests.slice(0,12),
    truncated:summary.truncated||summary.affected.length>12||summary.affectedTests.length>12};
}
module.exports={analyzePullRequest,impactContext,summaryContext,symbolChanges};
