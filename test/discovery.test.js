"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {reviewCheckout}=require("../src");
async function repo(t,files){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-context-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  async function write(name,value){await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});await fs.writeFile(path.join(root,name),value);}
  for(const [name,value] of Object.entries(files))await write(name,value);
  git("add",".");git("commit","-m","base");return {root,git,write,head:git("rev-parse","HEAD")};
}
test("discovers guidance, callers, tests and approved cross-repo source",async t=>{
  const main=await repo(t,{"AGENTS.md":"Use safe validation","README.md":"Project conventions","src/validator.js":"export function validateThing() { return true; }\n","src/caller.js":"import {validateThing} from './validator.js';\nvalidateThing();","test/validator.test.js":"validateThing();","src/other.js":"unrelated();"});
  const other=await repo(t,{"client.js":"validateThing();","private.txt":"external context",".env":"never share"});
  await main.write("src/validator.js","export function validateThing() { return false; }\n");main.git("add",".");main.git("commit","-m","change");
  let round=0;
  const result=await reviewCheckout({directory:main.root,baseRef:main.head,relatedCheckouts:[{id:"client",directory:other.root}],runSession:async input=>{
    if(input.kind==="summary")return {summary:"Reviewed"};
    if(round++===0){
      assert.match(input.prompt,/Use safe validation/);assert.match(input.prompt,/Project conventions/);
      assert.match(input.prompt,/src\/caller\.js/);assert.match(input.prompt,/test\/validator\.test\.js/);assert.match(input.prompt,/client\.js/);
      return {requests:[{repository:"client",path:"client.js"},{repository:"unknown",path:"private.txt"},{repository:"client",path:".env"}]};
    }
    assert.match(input.prompt,/validateThing/);assert.match(input.prompt,/Repository not approved/);
    assert.doesNotMatch(input.prompt,/never share|external context/);
    return {findings:[],notes:"Checked callers"};
  }});
  assert.equal(result.complete,true);
});
