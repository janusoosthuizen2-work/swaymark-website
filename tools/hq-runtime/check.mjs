import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import "./push.mjs";
import "./gmail.mjs";

const source=readFileSync(new URL("../../hq/app.js",import.meta.url),"utf8");
function fixture(){
 const sessionStorage={getItem:()=>null,setItem(){},removeItem(){}};
 const document={querySelector:()=>null,addEventListener(){},visibilityState:"visible"};
 const context=vm.createContext({sessionStorage,document,window:{setInterval(){}},URL,Intl,Date,console});
 vm.runInContext(source,context);
 vm.runInContext('render=()=>{}; globalThis.messages=[]; notice=t=>messages.push(t); S.session={id:"owner",expires:Date.now()+3600000};',context);
 const run=code=>vm.runInContext(code,context);
 return {run,context};
}

test("indexed lookups preserve kinds, order, and copy semantics; replacement invalidates index",()=>{
 const {run}=fixture();
 assert.equal(run('S.items=[{id:"a",kind:"clients"},{id:"b",kind:"clients"},{id:"c",kind:"enquiries"}]; list("clients").reverse(); list("clients")[0].id'),"a");
 assert.equal(run('byId("enquiries","a")'),undefined);
 assert.equal(run('byId("clients","b").id'),"b");
 assert.equal(run('S.items=[{id:"d",kind:"clients"}]; byId("clients","b")'),undefined);
 assert.equal(run('byId("clients","d").id'),"d");
 assert.equal(run('S.items=[];list("clients").length'),0);
});

test("quote amounts retain cents",()=>{
 const {run}=fixture();
 assert.equal(run('money(1234.56)'),new Intl.NumberFormat("en-ZA",{style:"currency",currency:"ZAR",maximumFractionDigits:2}).format(1234.56));
 assert.notEqual(run('money(10.50)'),run('money(10)'));
});

test("loading uses deterministic paging and reports failures without discarding good records",async()=>{
 const {run}=fixture();
 run('globalThis.queries=[];db=async(method,params)=>{queries.push(params);return [{id:"known",kind:"enquiries",payload:{name:"Example"},created_at:"2026-01-01"}]};');
 assert.equal(await run('fetchItems()'),true);
 assert.match(run('queries[0]'),/order=created_at\.desc,id\.desc/);
 assert.equal(run('byId("enquiries","known").name'),"Example");
 run('db=async()=>{throw Error("Network unavailable")};');
 assert.equal(await run('fetchItems()'),false);
 assert.equal(run('S.error'),"Network unavailable");
 assert.equal(run('byId("enquiries","known").id'),"known");
});

test("a stale load cannot overwrite newer workspace records",async()=>{
 const {run}=fixture();
 run('globalThis.finishOld=null; db=()=>new Promise(resolve=>{finishOld=resolve}); globalThis.oldLoad=fetchItems(); db=async()=>[{id:"new",kind:"clients",payload:{name:"Current"}}];');
 assert.equal(await run('fetchItems()'),true);
 run('finishOld([{id:"old",kind:"clients",payload:{name:"Stale"}}]);');
 assert.equal(await run('oldLoad'),false);
 assert.equal(run('byId("clients","new").name'),"Current");
 assert.equal(run('byId("clients","old")'),undefined);
});

test("a load completing after sign out cannot repopulate records",async()=>{
 const {run}=fixture();
 run('globalThis.finishLoad=null; db=()=>new Promise(resolve=>{finishLoad=resolve}); globalThis.pending=fetchItems(); S.session=null;S.items=[];finishLoad([{id:"private",kind:"clients",payload:{name:"Private"}}]);');
 assert.equal(await run('pending'),false);
 assert.equal(run('S.items.length'),0);
});

test("poll does not notify on failed refresh, but does after a genuinely new lead loads",async()=>{
 const {run}=fixture();
 run('S.items=[{id:"known",kind:"enquiries"}];db=async(method,params)=>{if(params.includes("kind=eq.enquiries"))return [{id:"known",kind:"enquiries"},{id:"fresh",kind:"enquiries"}];throw Error("Offline");};');
 await run('checkNewWebsiteEnquiries()');
 assert.equal(run('messages.length'),0);
 run('db=async(method,params)=>params.includes("kind=eq.enquiries")?[{id:"known",kind:"enquiries"},{id:"fresh",kind:"enquiries"}]:[{id:"known",kind:"enquiries",payload:{}},{id:"fresh",kind:"enquiries",payload:{}}];');
 await run('checkNewWebsiteEnquiries()');
 assert.equal(run('messages.length'),1);
 assert.equal(run('byId("enquiries","fresh").id'),"fresh");
 await run('checkNewWebsiteEnquiries()');
 assert.equal(run('messages.length'),1);
});

test("background checker leaves active edits and hidden tabs alone",async()=>{
 const {run,context}=fixture();
 run('globalThis.calls=0;db=async()=>{calls++;return []};');
 context.document.visibilityState="hidden";
 await run('checkNewWebsiteEnquiries()');
 context.document.visibilityState="visible";
 context.document.querySelector=selector=>selector==="#edit-dialog"?{}:null;
 await run('checkNewWebsiteEnquiries()');
 assert.equal(run('calls'),0);
});

test("both private enquiry editors preserve the website receipt across owner edits",async()=>{
 const {run}=fixture();
 run('S.items=[{id:"lead",kind:"enquiries",websiteIntakeFingerprint:"original"}]; db=async (method,path,body)=>{globalThis.saved=body.payload}; fetchItems=async()=>true;');
 await run('modify("lead",{name:"Edited"})');
 assert.equal(run('JSON.stringify(saved)'),JSON.stringify({name:"Edited",websiteIntakeFingerprint:"original"}));

 const secureApp=readFileSync(new URL("../../app/secure.js",import.meta.url),"utf8");
 const scriptEnd=secureApp.indexOf('document.addEventListener("click",actionHandler);');
 assert.ok(scriptEnd>0);
 const context={window:{},document:{getElementById:()=>null,querySelector:()=>null}};
 vm.runInNewContext(secureApp.slice(0,scriptEnd)+`
 db.enquiries.push({id:"lead",websiteIntakeFingerprint:"original"});
 api=async (method,path,body)=>{globalThis.saved=body.payload};
 globalThis.save=storeRecord;
 })();`,context);
 await context.save("PATCH","enquiries","lead",{name:"Edited"});
 assert.equal(JSON.stringify(context.saved),JSON.stringify({name:"Edited",websiteIntakeFingerprint:"original"}));
});
