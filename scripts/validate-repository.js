"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const files=execFileSync("git",["ls-files","-z"],{cwd:root}).toString().split("\0").filter(Boolean);
for(const file of files.filter(f=>/\.(?:js|mjs|cjs)$/.test(f))){
  execFileSync(process.execPath,["--check",path.join(root,file)],{stdio:"inherit"});
}
const pkg=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8"));
assert.equal(pkg.license,"AGPL-3.0-only");
const license=fs.readFileSync(path.join(root,"LICENSE"),"utf8");
assert.match(license,/GNU AFFERO GENERAL PUBLIC LICENSE/);
assert.match(license,/13\. Remote Network Interaction/);
assert.match(license,/END OF TERMS AND CONDITIONS/);
assert.ok(license.length>32000);
const upstream=files.filter(f=>/^docs\/attribution\/\d+-.*\.md$/.test(f));
for(const file of upstream){
  const body=fs.readFileSync(path.join(root,file),"utf8");
  assert.match(body,/- Upstream: https:\/\/github\.com\/[^/\s]+\/[^/\s]+/);
  assert.match(body,/- Upstream license: /);
  assert.match(body,/## Contribution acknowledged/);
  assert.match(body,/## Scope|## Distribution notices/);
}
if(files.includes("tools/codegraph/Dockerfile")){
  for(const name of ["LICENSE.codegraph","THIRD_PARTY_NOTICES.codegraph"]){
    assert.ok(files.includes("tools/codegraph/"+name),"Missing Codegraph notice: "+name);
    assert.ok(fs.readFileSync(path.join(root,"tools/codegraph/Dockerfile"),"utf8").includes(name));
  }
}
console.log("Validated syntax, AGPL metadata, and "+upstream.length+" integration acknowledgments.");
