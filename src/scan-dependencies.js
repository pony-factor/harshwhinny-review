"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{randomUUID}=require("node:crypto");
const {localEndpoint,cliEnvironment}=require("./sandbox"),{loadOsv}=require("./osv");
const exec=promisify(execFile),IMAGE="harshwhinny-osv-scanner:2.7.1";
const MAX_FILES=64,MAX_BYTES=16*1024*1024,MAX_OUTPUT=8*1024*1024;
const LOCKFILES=new Set(["package-lock.json","npm-shrinkwrap.json","pnpm-lock.yaml","yarn.lock","bun.lock","Cargo.lock","go.mod","Pipfile.lock","poetry.lock","requirements.txt","pdm.lock","pylock.toml","uv.lock","Gemfile.lock","gems.locked","composer.lock","packages.lock.json","packages.config","deps.json"]);
function eligible(p){
  return typeof p==="string"&&p.length<=512&&!/[\x00-\x1f\x7f\\,:]/.test(p)&&p.split("/").every(x=>x&&x!=="."&&x!==".."&&![".git",".svn","node_modules"].includes(x.toLowerCase()))&&LOCKFILES.has(p.split("/").at(-1));
}
function candidateFiles(index,version){
  const changed=new Set(index.names);
  return (version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable&&changed.has(x.name)&&eligible(x.name)).map(x=>x.name).sort();
}
async function materialize(index,version,root,signal){
  const candidates=candidateFiles(index,version),names=new Set();let bytes=0,skipped=0;
  for(const name of candidates){
    signal?.throwIfAborted();
    if(names.size>=MAX_FILES){skipped++;continue;}
    const source=await index.read(name,version);
    if(source.omitted||typeof source.text!=="string"){skipped++;continue;}
    const size=Buffer.byteLength(source.text);
    if(bytes+size>MAX_BYTES){skipped++;continue;}
    const file=path.join(root,...name.split("/"));
    await fs.mkdir(path.dirname(file),{recursive:true,mode:0o755});
    await fs.writeFile(file,source.text,{flag:"wx",mode:0o444});
    names.add(name);bytes+=size;
  }
  return {names,coverage:{eligible:candidates.length,exported:names.size,skipped,bytes}};
}
function args(endpoint,image,name,snapshot,names){
  if(!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||!/^sha256:[a-f0-9]{64}$/.test(image)||!/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(snapshot)||/[,\r\n]/.test(snapshot)||!names.length||names.length>MAX_FILES||!names.every(eligible))throw Error("Invalid OSV sandbox arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never","--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true","--pids-limit","128","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777","--env","HOME=/tmp","--env","OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY=/opt/osv-db",
    "--mount","type=bind,source="+snapshot+",target=/snapshot,readonly","--workdir","/snapshot","--entrypoint","/usr/local/bin/osv-scanner",image,
    "scan","source","--offline","--no-resolve","--no-call-analysis=go,rust","--all-packages","--all-vulns","--format=json","--config=/opt/osv/empty.toml",...names.map(p=>"--lockfile=/snapshot/"+p)];
}
function normalizedReport(stdout,names){
  if(typeof stdout!=="string"||Buffer.byteLength(stdout)>MAX_OUTPUT)throw Error("Invalid OSV output size");
  const raw=JSON.parse(stdout);
  if(!Array.isArray(raw?.results)||raw.results.length>MAX_FILES)throw Error("Invalid OSV results");
  const results=[],seen=new Set();let rejected=0,packages=0,vulnerabilities=0;
  for(const row of raw.results){
    const p=row?.source?.path;
    const name=typeof p==="string"?(p.startsWith("/snapshot/")?p.slice(10):p.startsWith("./")?p.slice(2):p):null;
    if(!names.has(name)||seen.has(name)||row.source.type!=="lockfile"||!Array.isArray(row.packages)){rejected++;continue;}
    seen.add(name);
    const clean=[];
    for(const pkg of row.packages){
      if(++packages>20000)throw Error("OSV package budget exceeded");
      const {name,ecosystem,version}=pkg?.package||{};
      if(![name,ecosystem,version].every(x=>typeof x==="string"&&x.length>0&&x.length<=200)||!Array.isArray(pkg.vulnerabilities??[])){rejected++;continue;}
      const vulns=[];
      for(const v of pkg.vulnerabilities??[]){
        if(++vulnerabilities>20000)throw Error("OSV advisory budget exceeded");
        if(typeof v?.id!=="string"||v.id.length>150||!Array.isArray(v.aliases??[])||(v.aliases??[]).length>100||!(v.aliases??[]).every(x=>typeof x==="string"&&x.length<=150)){rejected++;continue;}
        vulns.push({id:v.id,aliases:v.aliases??[]});
      }
      clean.push({package:{name,ecosystem,version},vulnerabilities:vulns});
    }
    results.push({source:{path:name,type:"lockfile"},packages:clean});
  }
  return {report:{results},seen:seen.size,rejected,vulnerabilities};
}
async function scanVersion(index,version,{endpoint,image,execute,signal}){
  const revision=version==="head"?index.head:index.ancestor;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-osv-")),name="harshwhinny-"+randomUUID();
  const opts={signal,shell:false,env:cliEnvironment(),timeout:180000,maxBuffer:MAX_OUTPUT};
  let launched=false,coverage;
  try{
    const snapshot=path.join(await fs.realpath(dir),"snapshot");await fs.mkdir(snapshot,{mode:0o755});
    const staged=await materialize(index,version,snapshot,signal);coverage=staged.coverage;
    signal?.throwIfAborted();await index.assertCurrent();
    if(!staged.names.size)return {status:coverage.eligible?"unavailable":"not applicable",revision,coverage,reason:coverage.eligible?"No readable lockfile could be staged":"No supported changed lockfiles"};
    launched=true;
    let result,exitCode=0;
    try{result=await execute("docker",args(endpoint,image,name,snapshot,[...staged.names]),opts);}
    catch(error){
      signal?.throwIfAborted();
      // OSV exits 1 for discovered vulnerabilities, not for clean success.
      // Other nonzero codes (including Docker errors) are not usable scans.
      if(error.code!==1||error.killed||error.signal||typeof error.stdout!=="string")throw error;
      result=error;exitCode=1;
    }
    signal?.throwIfAborted();await index.assertCurrent();
    const normalized=normalizedReport(result.stdout,staged.names);
    if(exitCode===1&&!normalized.vulnerabilities)throw Error("Missing vulnerability results");
    if(!normalized.seen)return {status:"unavailable",revision,coverage,reason:"No requested lockfile reported"};
    // Scanner output cannot prove advisory database freshness or exhaustive
    // coverage. Only compare absence when every staged input is represented,
    // no input was skipped, and no diagnostics indicate a partial scan.
    const complete=coverage.skipped===0&&normalized.seen===staged.names.size&&normalized.rejected===0&&typeof result.stderr==="string"&&!/\b(?:error|warn(?:ing)?|failed|missing|skipp(?:ed|ing)|unavailable)\b/i.test(result.stderr);
    return {status:complete?"available":"partial",revision,coverage:{...coverage,reported:normalized.seen,rejected:normalized.rejected},exitCode,
      entry:{revision,report:normalized.report,complete,analysisKey:image}};
  }catch(error){
    signal?.throwIfAborted();await index.assertCurrent();
    return {status:"unavailable",revision,coverage,reason:"Offline dependency scan failed or database unavailable"};
  }finally{
    if(launched)try{await execute("docker",["--host",endpoint,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
async function scanDependencies(index,{requested=false,signal,execute=exec,endpoint}={}){
  if(requested!==true){if(requested!==false)throw Error("Explicit dependency scan setting required");return undefined;}
  signal?.throwIfAborted();
  const absent=(status,reason)=>({summary:{provider:"OSV-Scanner",generation:{status,reason}},forFile:()=>undefined});
  if(!candidateFiles(index,"head").length&&!candidateFiles(index,"base").length)return absent("not applicable","No supported changed readable lockfiles");
  let host,image;
  try{
    host=endpoint||await localEndpoint();
    if(!/^unix:\/\/\/[^\r\n]+$/.test(host))return absent("unavailable","Local Docker required");
    const r=await execute("docker",["--host",host,"image","inspect","--format","{{.Id}}",IMAGE],{signal,timeout:10000,maxBuffer:4096,shell:false,env:cliEnvironment()});
    image=r.stdout.trim();
    if(!/^sha256:[a-f0-9]{64}$/.test(image))return absent("unavailable","Invalid local scanner image");
  }catch(error){signal?.throwIfAborted();return absent("unavailable","Local scanner image or Docker unavailable");}
  const head=await scanVersion(index,"head",{endpoint:host,image,execute,signal});
  const base=await scanVersion(index,"base",{endpoint:host,image,execute,signal});
  const result=loadOsv(index,{head:head.entry,base:base.entry});
  const describe=({entry,...rest})=>rest;
  const status=head.entry&&base.entry&&head.status==="available"&&base.status==="available"?"available":head.entry||base.entry?"partial":"unavailable";
  return {...result,summary:{...result.summary,generation:{status,head:describe(head),base:describe(base),caveat:"Offline database snapshot installed by the user; freshness and advisory completeness are not established."}}};
}
module.exports={scanDependencies,args,eligible,normalizedReport,IMAGE};
