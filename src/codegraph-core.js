"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{randomUUID}=require("node:crypto");
const {localEndpoint,cliEnvironment}=require("./sandbox");
const executeDefault=promisify(execFile);
const IMAGE="harshwhinny-codegraph:3.6.0";
const MAX_FILES=3000,MAX_BYTES=64*1024*1024,MAX_EDGES=20000;
function safe(name){
  return typeof name==="string"&&name.length>0&&name.length<=512&&!/[\x00-\x1f\x7f\\]/.test(name)&&
    name.split("/").every(x=>x&&x!=="."&&x!==".."&&x.toLowerCase()!==".git");
}
function containerArgs(endpoint,name,snapshot){
  if(!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||!/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(snapshot)||/[,\r\n]/.test(snapshot))throw Error("Invalid Codegraph sandbox arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never",
    "--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true",
    "--pids-limit","128","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/tmp:rw,nosuid,nodev,size=256m,mode=1777","--env","HOME=/tmp",
    "--mount","type=bind,source="+snapshot+",target=/snapshot,readonly",
    "--workdir","/snapshot","--entrypoint","node",IMAGE,"/opt/codegraph/runner.mjs"];
}
async function materialize(index,version,root,signal){
  const manifest=version==="head"?index.manifest:index.baseManifest;
  const changed=new Set(index.names);
  const candidates=manifest.filter(x=>x.readable).sort((a,b)=>Number(changed.has(b.name))-Number(changed.has(a.name))||(a.name<b.name?-1:a.name>b.name?1:0));
  const names=new Set();let bytes=0,skipped=0;
  for(const item of candidates){
    signal?.throwIfAborted();
    if(!safe(item.name)||names.size>=MAX_FILES){skipped++;continue;}
    const source=await index.read(item.name,version);
    if(typeof source.text!=="string"||source.omitted){skipped++;continue;}
    const size=Buffer.byteLength(source.text);
    if(bytes+size>MAX_BYTES){skipped++;continue;}
    const filename=path.join(root,...item.name.split("/"));
    // Exclusive writes also reject case-folding collisions on the host.
    await fs.mkdir(path.dirname(filename),{recursive:true,mode:0o755});
    await fs.writeFile(filename,source.text,{flag:"wx",mode:0o444});
    names.add(item.name);bytes+=size;
  }
  return {names,coverage:{eligible:candidates.length,exported:names.size,skipped,bytes}};
}
function normalizeGraph(raw,names){
  if(!raw||!Array.isArray(raw.nodes)||!Array.isArray(raw.edges)||raw.nodes.length>MAX_FILES||raw.edges.length>MAX_EDGES)throw Error("Invalid Codegraph result");
  const files=new Set(raw.nodes.filter(x=>safe(x)&&names.has(x))),incoming=new Map(),seen=new Set();
  let rejected=raw.nodes.length-files.size;
  for(const e of raw.edges){
    if(!e||!files.has(e.from)||!files.has(e.to)||e.from===e.to){rejected++;continue;}
    const key=JSON.stringify([e.from,e.to]);
    if(seen.has(key))continue;seen.add(key);
    if(!incoming.has(e.to))incoming.set(e.to,[]);
    incoming.get(e.to).push({path:e.from,resolution:e.resolution==="precise"?"precise":e.resolution==="heuristic"?"heuristic":"unknown"});
  }
  for(const list of incoming.values())list.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {files,incoming,coverage:{indexed:files.size,edges:seen.size,rejected,truncated:raw.truncated===true}};
}
function impact(graph,name){
  if(graph.status!=="available")return {status:graph.status};
  if(!graph.files.has(name))return {status:"not indexed"};
  const queue=[{path:name,depth:0}],seen=new Set([name]),affected=[];
  let truncated=false,visits=0;
  outer:for(let i=0;i<queue.length;i++){
    const current=queue[i];
    for(const edge of graph.incoming.get(current.path)||[]){
      if(++visits>1000){truncated=true;break outer;}
      if(seen.has(edge.path))continue;
      if(current.depth>=2||affected.length>=12){truncated=true;continue;}
      seen.add(edge.path);
      const item={...edge,via:current.path,depth:current.depth+1};
      affected.push(item);queue.push(item);
    }
  }
  return {status:"available",affected,truncated};
}
async function runVersion(index,version,{signal,endpoint,execute}){
  const revision=version==="head"?index.head:index.ancestor;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-codegraph-"));
  const name="harshwhinny-"+randomUUID();
  const opts={signal,timeout:180000,maxBuffer:8*1024*1024,shell:false,env:cliEnvironment()};
  let launched=false;
  try{
    const snapshot=path.join(await fs.realpath(dir),"snapshot");
    await fs.mkdir(snapshot,{mode:0o755});
    const {names,coverage}=await materialize(index,version,snapshot,signal);
    signal?.throwIfAborted();await index.assertCurrent();
    if(!names.size)return {status:"unavailable",revision,reason:"No readable text files",coverage};
    launched=true;
    const {stdout}=await execute("docker",containerArgs(endpoint,name,snapshot),opts);
    signal?.throwIfAborted();await index.assertCurrent();
    const graph=normalizeGraph(JSON.parse(stdout),names);
    return {status:"available",revision,...graph,coverage:{...coverage,...graph.coverage}};
  }catch(error){
    signal?.throwIfAborted();
    await index.assertCurrent();
    return {status:"unavailable",revision,reason:"Isolated Codegraph build or output validation failed"};
  }finally{
    if(launched)try{await execute("docker",["--host",endpoint,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
async function codegraphImpact(index,{approveCodegraph,signal,execute=executeDefault,endpoint}={}){
  if(approveCodegraph===undefined)return undefined;
  if(typeof approveCodegraph!=="function")throw Error("Explicit Codegraph approval callback required");
  signal?.throwIfAborted();
  const approved=await approveCodegraph({head:index.head,ancestor:index.ancestor,image:IMAGE,files:index.manifest.filter(x=>x.readable).length});
  signal?.throwIfAborted();await index.assertCurrent();
  if(approved!==true)return {summary:{provider:"codegraph-core",status:"declined"},forFile:()=>undefined};
  let host;
  try{host=endpoint||await localEndpoint();}
  catch{return {summary:{provider:"codegraph-core",status:"unavailable",reason:"Local Docker is unavailable"},forFile:()=>undefined};}
  const head=await runVersion(index,"head",{signal,endpoint:host,execute});
  const base=await runVersion(index,"base",{signal,endpoint:host,execute});
  const describe=({status,revision,reason,coverage})=>({status,revision,...(reason?{reason}:{}),...(coverage?{coverage}:{})});
  const caveat="Codegraph file dependency candidates from bounded Git text snapshots; not a compiler proof, a complete call graph, or evidence that tests ran.";
  return {summary:{provider:"codegraph-core",head:describe(head),base:describe(base),caveat},
    forFile:name=>({head:impact(head,name),base:impact(base,name),caveat})};
}
module.exports={codegraphImpact,containerArgs,normalizeGraph,materialize,impact,IMAGE};
