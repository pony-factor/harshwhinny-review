"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{randomUUID}=require("node:crypto");
const {localEndpoint,cliEnvironment}=require("./sandbox");
const {materialize}=require("./codegraph-core");
const {loadCodeReviewGraph}=require("./code-review-graph");
const exec=promisify(execFile);
const IMAGE="harshwhinny-code-review-graph:82ee979";
const MAX_OUTPUT=24*1024*1024;
function args(endpoint,image,name,snapshot){
  if(!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||!/^sha256:[a-f0-9]{64}$/.test(image)||
    !/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(snapshot)||/[,\r\n]/.test(snapshot))
    throw Error("Invalid local graph sandbox arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never",
    "--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true",
    "--pids-limit","128","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/work:rw,nosuid,nodev,noexec,size=512m,mode=1777",
    "--tmpfs","/tmp:rw,nosuid,nodev,exec,size=512m,mode=1777",
    "--env","HOME=/work/home","--env","XDG_CACHE_HOME=/tmp/grammar-cache","--env","TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=/tmp/grammar-cache","--env","PYTHONDONTWRITEBYTECODE=1",
    "--mount","type=bind,source="+snapshot+",target=/snapshot,readonly",
    "--workdir","/work","--entrypoint","python",image,"/opt/crg/runner.py"];
}
function sanitize(raw,names){
  if(!Array.isArray(raw?.nodes)||!Array.isArray(raw?.edges)||raw.nodes.length>100000||raw.edges.length>300000)
    throw Error("Invalid local graph output");
  const nodes=[],edges=[],ids=new Set(),ambiguous=new Set(),owners=new Map();
  const relative=p=>{
    if(typeof p!=="string")return null;
    const q=p.startsWith("/work/repo/")?p.slice("/work/repo/".length):p;
    return names.has(q)?q:null;
  };
  for(const n of raw.nodes){
    const file=relative(n?.file_path),id=n?.qualified_name;
    if(!file||typeof id!=="string"||!id||id.length>4096)continue;
    if(owners.has(id)&&owners.get(id)!==file)ambiguous.add(id);
    owners.set(id,file);
  }
  // Replace graph symbol names with opaque local identifiers before passing
  // the export to the existing importer; only validated paths survive.
  const mapping=new Map();
  for(const [id,file] of owners){
    if(ambiguous.has(id))continue;
    const key=String(mapping.size);mapping.set(id,key);ids.add(key);
    nodes.push({qualified_name:key,file_path:file});
  }
  const kinds=new Set(["CALLS","IMPORTS_FROM","INHERITS","IMPLEMENTS","TESTED_BY","DEPENDS_ON","REFERENCES"]);
  for(const e of raw.edges){
    const source=mapping.get(e?.source),target=mapping.get(e?.target);
    if(ids.has(source)&&ids.has(target)&&kinds.has(e?.kind))edges.push({source,target,kind:e.kind});
  }
  return {nodes,edges};
}
async function generateVersion(index,version,{endpoint,image,execute,signal}){
  const revision=version==="head"?index.head:index.ancestor;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-crg-"));
  const name="harshwhinny-"+randomUUID(),opts={signal,shell:false,env:cliEnvironment(),timeout:180000,maxBuffer:MAX_OUTPUT};
  let launched=false,coverage;
  try{
    const snapshot=path.join(await fs.realpath(dir),"snapshot");
    await fs.mkdir(snapshot,{mode:0o755});
    const staged=await materialize(index,version,snapshot,signal);
    coverage=staged.coverage;
    signal?.throwIfAborted();await index.assertCurrent();
    if(!staged.names.size)return {status:"unavailable",revision,coverage,reason:"No readable text files"};
    launched=true;
    const {stdout}=await execute("docker",args(endpoint,image,name,snapshot),opts);
    signal?.throwIfAborted();await index.assertCurrent();
    if(typeof stdout!=="string"||Buffer.byteLength(stdout)>MAX_OUTPUT)throw Error("Oversized graph");
    const graph=sanitize(JSON.parse(stdout),staged.names);
    if(!graph.nodes.length)return {status:"unavailable",revision,coverage,reason:"No indexed readable nodes"};
    return {status:"available",revision,coverage,entry:{revision,graph}};
  }catch(error){
    signal?.throwIfAborted();await index.assertCurrent();
    return {status:"unavailable",revision,coverage,reason:"Local graph generation failed"};
  }finally{
    if(launched)try{await execute("docker",["--host",endpoint,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
async function automaticCodeReviewGraph(index,{enabled=true,signal,execute=exec,endpoint}={}){
  if(enabled===false)return undefined;
  if(enabled!==true)throw Error("Invalid automatic graph setting");
  signal?.throwIfAborted();
  const absent=reason=>({summary:{provider:"code-review-graph",generation:{status:"unavailable",reason}},forFile:()=>undefined});
  let host,image;
  try{
    host=endpoint||await localEndpoint();
    if(!/^unix:\/\/\/[^\r\n]+$/.test(host))return absent("Local Docker required");
    // No implicit pull or build. Resolve the local tag once and launch by
    // immutable image ID so retagging during a review cannot swap the runner.
    const result=await execute("docker",["--host",host,"image","inspect","--format","{{.Id}}",IMAGE],
      {signal,timeout:10000,maxBuffer:4096,shell:false,env:cliEnvironment()});
    image=result.stdout.trim();
    if(!/^sha256:[a-f0-9]{64}$/.test(image))return absent("Invalid local image");
  }catch(error){signal?.throwIfAborted();return absent("Local graph image or Docker unavailable");}
  const head=await generateVersion(index,"head",{endpoint:host,image,execute,signal});
  const base=await generateVersion(index,"base",{endpoint:host,image,execute,signal});
  const imported=loadCodeReviewGraph(index,{head:head.entry,base:base.entry});
  const describe=({entry,...rest})=>rest;
  return {...imported,summary:{...imported.summary,generation:{status:head.entry&&base.entry?"available":head.entry||base.entry?"partial":"unavailable",head:describe(head),base:describe(base)}}};
}
module.exports={automaticCodeReviewGraph,args,sanitize,IMAGE};
