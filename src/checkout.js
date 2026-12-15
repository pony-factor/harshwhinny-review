"use strict";
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {isUtf8} = require("node:buffer");
const exec = promisify(execFile);
const MAX_FILE = 256 * 1024;
const MAX_PATCH = 48 * 1024;
const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;

async function git(root, args, maxBuffer=16*1024*1024) {
  return (await exec("git", ["--no-optional-locks","--literal-pathspecs", ...args], {
    cwd:root, encoding:"buffer", maxBuffer, timeout:30000,
    env:{...process.env,GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0"}
  })).stdout;
}
function text(bytes) {
  if (!isUtf8(bytes) || bytes.includes(0)) throw Error("Non-text Git data");
  return bytes.toString("utf8");
}
function records(bytes) {
  if (!isUtf8(bytes)) throw Error("Non-UTF-8 paths");
  return bytes.toString("utf8").split("\0").filter(Boolean);
}
function safePath(name) {
  return typeof name==="string" && !!name && !/[\x00-\x1f\x7f\\]/.test(name) &&
    name.split("/").every(part=>part && ![".","..",".git"].includes(part.toLowerCase()));
}
function sensitive(name) {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)|credentials(?:\.[^/]+)?|[^/]+\.(?:pem|key|p12|pfx))$/i.test(name);
}
async function revision(root, ref) {
  const sha=text(await git(root,["rev-parse","--verify","--end-of-options",ref+"^{commit}"])).trim();
  if(!SHA.test(sha)) throw Error("Invalid revision");
  return sha;
}
function changedLines(patch) {
  const found=new Set();
  let left=0,right=0,hunk=false;
  for(const line of patch.split("\n")){
    const m=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if(m){left=Number(m[1]);right=Number(m[2]);hunk=true;continue;}
    if(!hunk)continue;
    if(line.startsWith("+"))found.add("RIGHT:"+right++);
    else if(line.startsWith("-"))found.add("LEFT:"+left++);
    else if(line.startsWith(" ")){left++;right++;}
    else if(!line.startsWith("\\"))hunk=false;
  }
  return found;
}
async function openCheckout(directory, baseRef) {
  if(typeof baseRef!=="string" || !baseRef.trim())throw Error("Explicit PR base required");
  const root=text(await git(directory,["rev-parse","--show-toplevel"])).trim();
  const head=await revision(root,"HEAD"),base=await revision(root,baseRef);
  async function assertCurrent(){
    if(await revision(root,"HEAD")!==head || await revision(root,baseRef)!==base ||
      (await git(root,["status","--porcelain=v1","-z","--untracked-files=all"])).length)
      throw Error("Checkout or base changed, or checkout has uncommitted files");
  }
  await assertCurrent();
  const ancestors=text(await git(root,["merge-base","--all",base,head])).trim().split(/\s+/);
  if(ancestors.length!==1 || !SHA.test(ancestors[0]))throw Error("No unique merge base");
  const ancestor=ancestors[0], cache=new Map();
  async function inventory(revision){
    const entries=new Map();
    for(const row of records(await git(root,["ls-tree","-r","-z","-l",revision]))){
    const m=/^(\d+) (\w+) ([a-f0-9]+)\s+(\d+|-)\t([\s\S]+)$/.exec(row);
    if(!m || !safePath(m[5]))throw Error("Unsupported tree entry");
    const [,mode,type,sha,size,name]=m;
    entries.set(name,{name,sha,size:size==="-"?null:Number(size),
      readable:type==="blob" && /^100(?:644|755)$/.test(mode) && !sensitive(name) && Number(size)<=MAX_FILE});
  }
    return entries;
  }
  const [entries,baseEntries]=await Promise.all([inventory(head),inventory(ancestor)]);
  const names=records(await git(root,["diff","--name-only","-z","--no-renames",ancestor,head,"--"]));
  if(names.some(name=>!safePath(name)))throw Error("Unsafe changed path");
  const manifest=[...entries.values()].map(({name,sha,size,readable})=>({name,sha,size,readable}));
  const baseManifest=[...baseEntries.values()].map(({name,sha,size,readable})=>({name,sha,size,readable}));
  async function read(name,version="head"){
    if(!["head","base"].includes(version))throw Error("Unsupported source version");
    const entry=(version==="head"?entries:baseEntries).get(name);
    if(!entry)return {name,version,absent:true,omitted:"File does not exist in this revision"};
    if(!entry.readable)return {name,version,omitted:"Sensitive, non-regular, or oversized file"};
    const key=version+":"+name;
    if(!cache.has(key)){
      const bytes=await git(root,["cat-file","blob",entry.sha],MAX_FILE+1024);
      if(cache.size>=128)cache.delete(cache.keys().next().value);
      cache.set(key,isUtf8(bytes)&&!bytes.includes(0)?{name,version,text:bytes.toString("utf8")}:{name,version,omitted:"Binary file"});
    }
    return cache.get(key);
  }
  function list(prefix="",offset=0,version="head"){
    if(typeof prefix!=="string"||prefix.length>200||
      !Number.isSafeInteger(offset)||offset<0||!["head","base"].includes(version))
      throw Error("Invalid inventory request");
    const all=version==="head"?manifest:[...baseEntries.values()].map(({name,size,readable})=>({name,size,readable}));
    const matching=all.filter(item=>item.readable&&item.name.startsWith(prefix));
    const files=matching.slice(offset,offset+100);
    return {files,total:matching.length,nextOffset:offset+files.length<matching.length?offset+files.length:null,version};
  }
  async function search(query,offset=0){
    if(typeof query!=="string" || !query.trim() || query.length>160 ||
      !Number.isSafeInteger(offset)||offset<0)throw Error("Invalid literal search");
    const needle=query.toLowerCase(),hits=[];
    let cursor=offset,scanned=0;
    for(;cursor<manifest.length && scanned<250 && hits.length<12;cursor++,scanned++){
      const entry=manifest[cursor];if(!entry.readable)continue;
      const file=await read(entry.name);if(file.text===undefined)continue;
      const matches=[];
      for(const [i,line] of file.text.split("\n").entries()){
        if(line.toLowerCase().includes(needle))matches.push({line:i+1,text:line.slice(0,500)});
        if(matches.length===3)break;
      }
      if(matches.length)hits.push({name:entry.name,matches});
    }
    return {hits,scanned,nextOffset:cursor<manifest.length?cursor:null};
  }
  async function patch(name){
    if(!names.includes(name)||sensitive(name))return {name,omitted:"Protected or unchanged path"};
    const entry=entries.get(name),old=baseEntries.get(name);
    if((entry&&!entry.readable)||(old&&!old.readable))return {name,omitted:"Non-regular or oversized file"};
    let bytes;
    try{bytes=await git(root,["diff","--no-ext-diff","--no-textconv","--no-renames","--unified=3",ancestor,head,"--",name],MAX_PATCH+1);}
    catch(error){if(error.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER")return {name,omitted:"Oversized patch"};throw error;}
    if(bytes.length>MAX_PATCH || !isUtf8(bytes)||bytes.includes(0))return {name,omitted:"Oversized or binary patch"};
    const value=bytes.toString("utf8");
    if(/^Binary files .* differ$/m.test(value)||/^GIT binary patch$/m.test(value))return {name,omitted:"Binary patch"};
    if(/^(?:old mode|new mode|deleted file mode|new file mode) (?:120000|160000)$/m.test(value))return {name,omitted:"Non-regular change"};
    return {name,patch:value,lines:changedLines(value)};
  }
  return {root,head,base,ancestor,names,manifest,baseManifest,read,list,search,patch,assertCurrent};
}
module.exports={openCheckout,changedLines};
