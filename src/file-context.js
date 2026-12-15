"use strict";
const DIRECT=20*1024, CHUNK=14*1024, MAX_CHUNKS=96;
function chunkSource(text){
  const result=[];
  let start=0;
  while(start<text.length){
    let end=Math.min(text.length,start+10000);
    while(Buffer.byteLength(JSON.stringify(text.slice(start,end)))>CHUNK)end=start+Math.floor((end-start)/2);
    // Keep surrogate pairs together and prefer line boundaries when practical.
    if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    if(end<text.length){
      const boundary=text.lastIndexOf("\n",end-1)+1;
      if(boundary>start+(end-start)/2)end=boundary;
    }
    if(end<=start)throw Error("Unable to partition source");
    result.push({startOffset:start,endOffset:end,text:text.slice(start,end)});
    if(result.length>MAX_CHUNKS)throw Error("Changed file exceeds full-source inspection budget");
    start=end;
  }
  return result;
}
async function changedFileContext(index,name,{inspect,signal}={}){
  const snapshots=[];
  for(const version of ["base","head"]){
    const file=await index.read(name,version);
    if(file.absent===true){snapshots.push({version,absent:true});continue;}
    if(typeof file.text!=="string")throw Error("Cannot inspect complete "+version+" source");
    snapshots.push({version,bytes:Buffer.byteLength(file.text),text:file.text});
  }
  const changeKind=snapshots[0].absent?"added":snapshots[1].absent?"deleted":"modified";
  if(snapshots.every(s=>s.absent))throw Error("Changed path missing on both revisions");
  if(Buffer.byteLength(JSON.stringify(snapshots))<=DIRECT)return {changeKind,mode:"full",snapshots};
  if(typeof inspect!=="function")throw Error("Large changed file requires source inspection");
  const chunks=snapshots.flatMap(s=>s.absent?[]:chunkSource(s.text).map(chunk=>({version:s.version,...chunk})));
  if(chunks.length>MAX_CHUNKS)throw Error("Changed file exceeds full-source inspection budget");
  const digests=[];
  for(const [i,chunk] of chunks.entries()){
    signal?.throwIfAborted();
    const answer=await inspect({name,head:index.head,ancestor:index.ancestor,changeKind,
      chunkNumber:i+1,totalChunks:chunks.length,...chunk});
    if(typeof answer?.understanding!=="string"||!answer.understanding.trim()||answer.understanding.length>350)
      throw Error("Invalid source inspection result");
    digests.push({version:chunk.version,startOffset:chunk.startOffset,endOffset:chunk.endOffset,understanding:answer.understanding});
  }
  return {changeKind,mode:"chunked",snapshots:snapshots.map(({text,...info})=>info),
    inspectedChunks:digests.length,totalChunks:chunks.length,digests,
    caveat:"All source chunks were supplied to GPT. These are model summaries, not proof of correctness. Request exact lines to verify findings."};
}
module.exports={changedFileContext,chunkSource};
