"use strict";
// Import dependency evidence, never execute scanners or fetch advisories.
const MAX_BYTES=8*1024*1024,MAX_SOURCES=2000,MAX_PACKAGES=20000,MAX_VULNS=20000,MAX_HITS=10;
const token=(s,n=200)=>typeof s==="string"&&s.length>0&&s.length<=n&&/^[A-Za-z0-9@_./:+~!-]+$/.test(s);
const advisory=s=>token(s,150)&&/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(s);
const safe=p=>typeof p==="string"&&p.length<=512&&!/[\x00-\x1f\x7f\\]/.test(p)&&p.split("/").every(x=>x&&x!=="."&&x!==".."&&x.toLowerCase()!==".git");
function relative(p,root){
  if(typeof p!=="string")return null;
  if(p.startsWith("./"))p=p.slice(2);
  else if(root&&p.startsWith(root+"/"))p=p.slice(root.length+1);
  return safe(p)?p:null;
}
const key=(...values)=>JSON.stringify(values);
function loadVersion(index,entry,version){
  const revision=version==="head"?index.head:index.ancestor;
  const unavailable=reason=>({status:"unavailable",revision,reason});
  if(entry===undefined)return {status:"not supplied"};
  if(entry?.revision!==revision)return unavailable("OSV report revision mismatch");
  const report=entry.report,root=entry.sourceRoot;
  if(root!==undefined&&(typeof root!=="string"||!root.startsWith("/")||!safe(root.slice(1))))
    return unavailable("Invalid snapshot root");
  if(!Array.isArray(report?.results)||report.results.length>MAX_SOURCES)return unavailable("Invalid or oversized OSV report");
  try{if(Buffer.byteLength(JSON.stringify(report))>MAX_BYTES)return unavailable("OSV report exceeds input budget");}
  catch{return unavailable("OSV report is not JSON serializable");}
  const readable=new Set((version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable).map(x=>x.name));
  const changed=new Set(index.names),sources=new Set(),byFile=new Map(),identities=new Map();
  let packages=0,vulnerabilities=0,rejected=0,outside=0,truncated=false;
  outer:for(const row of report.results){
    const path=relative(row?.source?.path,root);
    if(!path||!readable.has(path)||!changed.has(path)||row.source.type!=="lockfile"){outside++;continue;}
    if(!Array.isArray(row.packages)){rejected++;continue;}
    sources.add(path);
    for(const pkg of row.packages){
      if(++packages>MAX_PACKAGES){truncated=true;break outer;}
      const {name,ecosystem,version:installed}=pkg?.package||{};
      if(!token(name)||!token(ecosystem,80)||!token(installed)||!Array.isArray(pkg.vulnerabilities??[])){rejected++;continue;}
      for(const vuln of pkg.vulnerabilities??[]){
        if(++vulnerabilities>MAX_VULNS){truncated=true;break outer;}
        if(!advisory(vuln?.id)||!Array.isArray(vuln.aliases??[])||(vuln.aliases??[]).length>100||
          !(vuln.aliases??[]).every(advisory)){rejected++;continue;}
        const ids=[...new Set([vuln.id,...(vuln.aliases??[])])].sort();
        const groupKey=key(path,ecosystem,name);
        if(!identities.has(groupKey))identities.set(groupKey,new Map());
        const aliases=identities.get(groupKey);
        for(const id of ids){
          if(!aliases.has(id))aliases.set(id,new Set());
          aliases.get(id).add(installed);
        }
        if(!byFile.has(path))byFile.set(path,[]);
        byFile.get(path).push({path,ecosystem,name,version:installed,ids});
      }
    }
  }
  const complete=entry.complete===true&&!rejected&&!truncated;
  return {status:complete?"available":"partial",revision,sources,byFile,identities,
    analysisKey:token(entry.analysisKey,128)?entry.analysisKey:undefined,
    coverage:{reportedChangedLockfiles:sources.size,packages:Math.min(packages,MAX_PACKAGES),advisoryRecords:Math.min(vulnerabilities,MAX_VULNS),rejected,outsideScope:outside,truncated}};
}
function classify(row,other,from,to){
  const aliases=other.identities?.get(key(row.path,row.ecosystem,row.name));
  const matched=row.ids.flatMap(id=>[...(aliases?.get(id)||[])]);
  if(matched.length)return matched.includes(row.version)?"also reported at same version":"also reported at another version";
  if(from.status!=="available"||to.status!=="available"||!from.analysisKey||from.analysisKey!==to.analysisKey||!to.sources.has(row.path))
    return "comparison unknown";
  return "not reported in comparable other snapshot";
}
function forFile(graph,other,path){
  if(!["available","partial"].includes(graph.status))return {status:graph.status};
  if(!graph.sources.has(path))return {status:"not reported scanned"};
  const rows=graph.byFile.get(path)||[],groups=new Map();
  // Merge aliases transitively for the same package/version in this file.
  // Use a union-find over advisory identifiers to avoid quadratic pair scans.
  const parents=new Map(),owners=new Map();
  function find(id){let r=id;while(parents.get(r)!==r)r=parents.get(r);
    while(id!==r){const p=parents.get(id);parents.set(id,r);id=p;}return r;}
  for(const row of rows){
    const prefix=key(row.ecosystem,row.name,row.version);
    const keys=row.ids.map(id=>key(prefix,id));
    for(const id of keys)if(!parents.has(id))parents.set(id,id);
    for(const id of keys.slice(1))parents.set(find(id),find(keys[0]));
    for(let i=0;i<keys.length;i++)owners.set(keys[i],{row,id:row.ids[i]});
  }
  for(const [id,{row,id:alias}] of owners){
    const root=find(id);
    if(!groups.has(root))groups.set(root,{...row,ids:new Set()});
    groups.get(root).ids.add(alias);
  }
  const candidates=[...groups.values()].map(r=>{
    const ids=[...r.ids].sort();
    return {...r,ids:ids.slice(0,12),aliasesTruncated:ids.length>12,comparison:classify({...r,ids},other,graph,other)};
  });
  const priority=x=>x.comparison==="not reported in comparable other snapshot"?0:x.comparison==="comparison unknown"?1:2;
  candidates.sort((a,b)=>priority(a)-priority(b)||key(a.ecosystem,a.name,a.version,a.ids).localeCompare(key(b.ecosystem,b.name,b.version,b.ids)));
  return {status:graph.status,candidates:candidates.slice(0,MAX_HITS),truncated:candidates.length>MAX_HITS};
}
function loadOsv(index,options){
  if(options===undefined)return undefined;
  if(!options||typeof options!=="object"||Array.isArray(options))throw Error("Invalid OSV reports");
  const head=loadVersion(index,options.head,"head"),base=loadVersion(index,options.base,"base");
  const describe=({status,revision,reason,coverage})=>({status,...(revision?{revision}:{}),...(reason?{reason}:{}),...(coverage?{coverage}:{})});
  const caveat="Host-supplied OSV findings and scan attestations are not proof of execution, reachability, or newly introduced or fixed vulnerabilities. Verify package versions, advisory applicability and diff anchors. An absent result does not establish safety.";
  return {summary:{provider:"OSV-Scanner",head:describe(head),base:describe(base),caveat},
    forFile:path=>({head:forFile(head,base,path),base:forFile(base,head,path),caveat})};
}
module.exports={loadOsv};
