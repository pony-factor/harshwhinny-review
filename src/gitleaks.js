"use strict";
// The scanner report may itself contain credentials. Never stringify it,
// copy finding fields, include them in errors, or send them to a model.
class SecretScanBlocked extends Error{
  constructor(reason){
    super("Source-sharing blocked by Gitleaks gate: "+reason);
    this.name="SecretScanBlocked";
  }
}
function requireCleanGitleaks(index,reports,{relatedCheckouts=[],signal}={}){
  signal?.throwIfAborted();
  if(reports===undefined)return undefined;
  if(!reports||typeof reports!=="object"||Array.isArray(reports))
    throw new SecretScanBlocked("invalid scan inputs");
  if(relatedCheckouts.length)
    throw new SecretScanBlocked("related checkouts are outside the attested scan scope");
  for(const [version,revision] of [["head",index.head],["base",index.ancestor]]){
    const entry=reports[version];
    if(!entry||entry.revision!==revision)
      throw new SecretScanBlocked(version+" snapshot report missing or revision mismatched");
    if(!Array.isArray(entry.report))
      throw new SecretScanBlocked(version+" JSON finding array missing or malformed");
    // Even an incomplete scan or malformed finding must not permit sharing.
    if(entry.report.length!==0)
      throw new SecretScanBlocked(version+" snapshot has reported secret candidates");
    if(entry.exitCode!==0||entry.complete!==true||entry.scope!=="full-snapshot")
      throw new SecretScanBlocked(version+" scan not attested complete and successful");
  }
  // Only fixed text and the already-known Git revisions leave the gate.
  return {provider:"Gitleaks",status:"host-attested empty reports",head:index.head,ancestor:index.ancestor,
    caveat:"Host attests to complete scans of both snapshots. No scanner execution or provenance is independently verified. Empty reports do not guarantee absence of secrets."};
}
module.exports={requireCleanGitleaks,SecretScanBlocked};
