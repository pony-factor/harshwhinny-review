"use strict";
const MAX_CHUNKS=8, CHUNK_SIZE=4000, MAX_RESULTS=20;
const stop=new Set("a an the of in on to for with and or is are be how where what which does do find show code function method class".split(" "));
function vector(value){
  return Array.isArray(value)&&value.length>0&&value.length<=4096&&value.every(Number.isFinite)&&value.some(x=>x!==0);
}
function cosine(a,b){
  if(!vector(a)||!vector(b)||a.length!==b.length)return null;
  // Scale first to avoid overflow and underflow in the norms.
  const scaleA=Math.max(...a.map(Math.abs)),scaleB=Math.max(...b.map(Math.abs));
  let dot=0,x=0,y=0;
  for(let i=0;i<a.length;i++){const u=a[i]/scaleA,v=b[i]/scaleB;dot+=u*v;x+=u*u;y+=v*v;}
  return Math.max(-1,Math.min(1,dot/Math.sqrt(x*y)));
}
function terms(value){
  const split=value.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/([A-Z])([A-Z][a-z])/g,"$1 $2");
  return [...new Set((split.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).filter(x=>!stop.has(x)))];
}
function identifiers(value){return [...new Set(value.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu)||[])];}
function partition(source){
  if(typeof source!=="string")throw Error("Expected source text");
  const chunks=[];
  let start=0,line=1;
  while(start<source.length){
    let end=Math.min(source.length,start+CHUNK_SIZE);
    if(end<source.length&&/[\uD800-\uDBFF]/.test(source[end-1]))end--;
    if(end<source.length){
      const newline=source.lastIndexOf("\n",end-1)+1;
      if(newline>start+CHUNK_SIZE/2)end=newline;
    }
    const text=source.slice(start,end),newlines=(text.match(/\n/g)||[]).length;
    chunks.push({startOffset:start,endOffset:end,startLine:line,endLine:line+newlines-(text.endsWith("\n")?1:0),text});
    start=end;line+=newlines;
  }
  return chunks;
}
async function semanticChunks(source,embed,{signal}={}){
  const all=partition(source);
  // Evenly spaced samples include the final portion of long files. Never
  // present sampled retrieval as exhaustive; exact symbols remain available.
  const selected=all.length<=MAX_CHUNKS?all:Array.from({length:MAX_CHUNKS},(_,i)=>all[Math.round(i*(all.length-1)/(MAX_CHUNKS-1))]);
  const chunks=[];
  let dimensions;
  for(const {text,...range} of selected){
    signal?.throwIfAborted();
    const embedding=await embed(text,{signal});
    if(!vector(embedding)||(dimensions!==undefined&&embedding.length!==dimensions))throw Error("Invalid embedding vector");
    dimensions=embedding.length;
    chunks.push({...range,vector:embedding});
  }
  return {chunks,coverage:{totalChunks:all.length,indexedChunks:chunks.length,sampled:chunks.length<all.length}};
}
function order(a,b){return a.path<b.path?-1:a.path>b.path?1:0;}
function matches(file,words){
  return (file.symbols||[]).filter(s=>words.has(s.name));
}
async function hybridSearch(graph,query,{embed,embeddingModel,signal,limit=MAX_RESULTS,excludePath}={}){
  if(typeof query!=="string"||!query.trim()||query.length>1000||!Number.isSafeInteger(limit)||limit<1||limit>MAX_RESULTS)throw Error("Invalid graph query");
  signal?.throwIfAborted();
  const words=new Set(identifiers(query)),tokens=terms(query);
  const files=graph.files.filter(file=>file.path!==excludePath);
  // Match exact identifiers anywhere in a natural language query, case
  // sensitively. Do not truncate the query to an invented symbol.
  const exact=files.flatMap(file=>matches(file,words).map(s=>({path:file.path,...s}))).sort((a,b)=>order(a,b)||a.line-b.line);
  let queryVector,semanticStatus="not-configured";
  const eligible=files.filter(f=>f.semanticChunks?.length&&(!embeddingModel||f.embeddingModel===embeddingModel));
  if(embed&&eligible.length){
    try{
      queryVector=await embed(query,{signal});
      signal?.throwIfAborted();
      if(!vector(queryVector))throw Error("Invalid query vector");
      semanticStatus="available";
    }catch(error){signal?.throwIfAborted();queryVector=undefined;semanticStatus="unavailable";}
  }else if(embed)semanticStatus="no-indexed-vectors";
  const rows=files.map(file=>{
    const exactDefinitions=matches(file,words);
    const exactReferences=(file.references||[]).filter(x=>words.has(x.name));
    const exactCalls=(file.calls||[]).filter(x=>words.has(x.name));
    const symbolTokens=new Set(terms((file.symbols||[]).map(x=>x.name).join(" ")));
    const otherTokens=new Set(terms([file.path,...(file.imports||[]),...(file.calls||[]).map(x=>x.name)].join(" ")));
    const lexical=tokens.reduce((n,t)=>n+(symbolTokens.has(t)?2:otherTokens.has(t)?1:0),0)/Math.max(1,tokens.length*2);
    let semantic=0,bestChunk,comparable=false;
    if(queryVector&&(!embeddingModel||file.embeddingModel===embeddingModel)){
      for(const chunk of file.semanticChunks||[]){
        const score=cosine(queryVector,chunk.vector);
        if(score===null)continue;
        comparable=true;
        if(score>semantic){semantic=score;bestChunk={startLine:chunk.startLine,endLine:chunk.endLine,startOffset:chunk.startOffset,endOffset:chunk.endOffset};}
      }
    }
    return {path:file.path,exactDefinitions,exactCalls,exactReferences,lexical,semantic,bestChunk,comparable,
      exactPath:query.trim()===file.path};
  });
  if(queryVector&&!rows.some(x=>x.comparable))semanticStatus="incompatible-vectors";
  // Reciprocal rank fusion combines lexical and vector rankings without
  // assuming their raw scores are calibrated on the same scale.
  const lexicalRank=new Map(rows.filter(x=>x.lexical>0).sort((a,b)=>b.lexical-a.lexical||order(a,b)).map((x,i)=>[x.path,i+1]));
  const semanticRank=new Map(rows.filter(x=>x.semantic>0).sort((a,b)=>b.semantic-a.semantic||order(a,b)).map((x,i)=>[x.path,i+1]));
  const ranked=rows.filter(x=>x.exactPath||x.exactDefinitions.length||x.exactCalls.length||x.exactReferences.length||x.lexical>0||x.semantic>0)
    .map(x=>{
      const lr=lexicalRank.get(x.path),sr=semanticRank.get(x.path);
      const score=(lr?1/(60+lr):0)+(sr?1/(60+sr):0);
      const tier=x.exactPath?3:x.exactDefinitions.length?2:x.exactCalls.length||x.exactReferences.length?1:0;
      return {path:x.path,score,lexical:x.lexical,semantic:x.semantic,tier,
        exactDefinitions:x.exactDefinitions.slice(0,8),exactCalls:x.exactCalls.slice(0,8),exactReferences:x.exactReferences.slice(0,8),
        ...(x.bestChunk?{bestChunk:x.bestChunk}:{}),
        reasons:[...(x.exactPath?["exact-path"]:[]),...(x.exactDefinitions.length?["exact-definition"]:[]),
          ...(x.exactCalls.length?["exact-call"]:[]),...(x.exactReferences.length?["exact-reference"]:[]),
          ...(lr?["lexical"]:[]),...(sr?["semantic"]:[])]};
    }).sort((a,b)=>b.tier-a.tier||b.score-a.score||order(a,b));
  return {exact:exact.slice(0,100),exactTotal:exact.length,ranked:ranked.slice(0,limit),totalMatches:ranked.length,
    semanticEnabled:semanticStatus==="available",semanticStatus,coverage:graph.coverage,
    caveat:"Search results are candidates, not verified behavior. Read the exact source ranges before reporting a finding."};
}
module.exports={semanticChunks,hybridSearch,partition};
