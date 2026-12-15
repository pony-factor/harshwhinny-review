"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const {createHash,randomUUID}=require("node:crypto");
const outcomes=new Set(["accepted","rejected","fixed","false-positive"]);
async function storage(root,directory){
  if(typeof directory!=="string"||!path.isAbsolute(directory))throw Error("Explicit feedback directory required");
  const canonical=await fs.realpath(root);
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const target=await fs.realpath(directory);
  if(target===canonical||target.startsWith(canonical+path.sep))throw Error("Feedback storage must be outside checkout");
  return path.join(target,createHash("sha256").update(canonical).digest("hex")+".feedback.json");
}
function validate(item){
  if(!item||typeof item.path!=="string"||item.path.length>512||!outcomes.has(item.outcome)||
    !/^[a-f0-9]{40,64}$/i.test(item.head||"")||typeof item.note!=="string"||item.note.length>1500)throw Error("Invalid human feedback");
  return {path:item.path,head:item.head,outcome:item.outcome,note:item.note};
}
async function load(filename){
  try{
    const stat=await fs.lstat(filename);
    if(!stat.isFile()||stat.size>2*1024*1024)throw Error("Invalid feedback store");
    const data=JSON.parse(await fs.readFile(filename,"utf8"));
    if(!Array.isArray(data)||data.length>500)throw Error("Invalid feedback store");
    return data.map(validate);
  }catch(error){if(error.code==="ENOENT")return [];throw error;}
}
async function recordFeedback({root,storageDirectory,feedback,confirm}){
  const item=validate(feedback);
  if(typeof confirm!=="function"||await confirm(item)!==true)throw Error("Explicit human feedback approval required");
  const filename=await storage(root,storageDirectory);
  // Serialize writers across processes rather than lose concurrent feedback.
  const lock=filename+".lock";
  let handle;
  try{handle=await fs.open(lock,"wx",0o600);}catch{throw Error("Feedback store is busy; retry explicitly");}
  const temporary=filename+"."+randomUUID()+".tmp";
  try{
    const entries=await load(filename);
    entries.push(item);
    await fs.writeFile(temporary,JSON.stringify(entries.slice(-500)),{flag:"wx",mode:0o600});
    await fs.rename(temporary,filename);
    return item;
  }finally{
    await fs.rm(temporary,{force:true});await handle.close();await fs.rm(lock,{force:true});
  }
}
async function relevantFeedback({root,storageDirectory,paths}){
  const filename=await storage(root,storageDirectory);
  const entries=await load(filename);
  return entries.filter(item=>paths.includes(item.path)).slice(-10);
}
module.exports={recordFeedback,relevantFeedback};
