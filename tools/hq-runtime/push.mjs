import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {webcrypto} from "node:crypto";
import {test} from "node:test";
import vm from "node:vm";

const source = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const origin = "https://swaymark.pages.dev";
const owner = "ceefdeb8-7358-4ece-969a-2505f373d0f5";
test("only the owner can enrol, a saved lead triggers signed private alerts, and testing never adds a lead", async () => {
  const devices = new Map(), tokens = new Map(), sends = [], leads = [], pending = [];
  let keys, handler;
  const fakeFetch = async (input, init={}) => {
    const url = new URL(input);
    const row = init.body && JSON.parse(init.body);
    if (url.pathname === "/auth/v1/user") return Response.json({id:init.headers.Authorization === "Bearer owner" ? owner : "other"});
    if (url.hostname === "challenges.cloudflare.com") return Response.json({success:true,hostname:"swaymark.pages.dev",action:"swaymark_contact"});
    if (url.pathname === "/rest/v1/swaymark_items") { leads.push(row); return new Response(null,{status:201}); }
    if (url.pathname === "/rest/v1/swaymark_push_keys") {
      if (row) keys ||= row;
      return Response.json(keys ? [keys] : []);
    }
    if (url.pathname === "/rest/v1/swaymark_push_tokens") {
      if (row) tokens.set(row.audience,row);
      const token = tokens.get(url.searchParams.get("audience")?.slice(3));
      return Response.json(token ? [token] : []);
    }
    if (url.pathname === "/rest/v1/swaymark_push_devices") {
      if (row) devices.set(row.endpoint,row);
      const endpoint = url.searchParams.get("endpoint")?.slice(3);
      if (init.method === "DELETE") devices.delete(endpoint);
      return Response.json([...devices.values()].filter(x => !endpoint || x.endpoint === endpoint));
    }
    sends.push({url,init});
    return new Response(null,{status:url.pathname === "/expired" ? 410 : 201});
  };
  vm.runInNewContext(source("supabase/functions/swaymark-public-enquiry/index.ts"),{
    URL,Response,Headers,TextDecoder,TextEncoder,AbortSignal,btoa,crypto:webcrypto,console,fetch:fakeFetch,
    Deno:{env:{get:name=>name === "SUPABASE_SECRET_KEYS" ? '{"default":"mock-key"}' : "test"},serve:f=>handler=f},
    EdgeRuntime:{waitUntil:p=>pending.push(p)}
  });
  const post = (suffix,body,bearer) => handler(new Request(origin+"/functions/v1/swaymark-public-enquiry"+suffix,{
    method:"POST",headers:{origin,"content-type":"application/json",...(bearer && {Authorization:"Bearer "+bearer})},body:JSON.stringify(body)
  }));
  const device = (action,endpoint) => post("/devices",{action,endpoint},"owner");
  assert.equal((await post("/devices",{action:"key"})).status,401);
  assert.equal((await post("/devices",{action:"key"},"other")).status,403);
  const {publicKey} = await (await device("key")).json();
  assert.equal(Buffer.from(publicKey,"base64url").length,65);
  const apple = "https://web.push.apple.com/Q123", expired = "https://fcm.googleapis.com/expired";
  assert.equal((await device("subscribe",origin+"/other")).status,400);
  for (const url of [apple,apple,expired]) assert.equal((await device("subscribe",url)).status,200);
  assert.equal(devices.size,2);
  assert.equal((await device("test",apple)).status,200);
  assert.equal(sends.length,1);
  assert.equal(leads.length,0);
  assert.equal((await post("",{})).status,400);
  assert.equal((await post("",{name:"Example",email:"sample@example.invalid",message:"Example private enquiry",service:"Website",consent:true,turnstileToken:"mocked-token"})).status,201);
  await Promise.all(pending);
  assert.equal(leads.length,1);
  assert.equal(sends.length,3);
  assert.equal(devices.has(expired),false);
  const publicCrypto = await webcrypto.subtle.importKey("raw",Buffer.from(publicKey,"base64url"),{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
  for (const {init,url} of sends) {
    assert.equal(init.body,undefined);
    assert.equal(init.redirect,"error");
    const [header,payload,signature] = init.headers.Authorization.match(/^vapid t=(.+), k=/)[1].split(".");
    assert.equal(JSON.parse(Buffer.from(payload,"base64url")).aud,url.origin);
    assert.ok(await webcrypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicCrypto,Buffer.from(signature,"base64url"),Buffer.from(header+"."+payload)));
  }
  assert.equal(sends[0].init.headers.Authorization,sends.findLast(x=>x.url.href===apple).init.headers.Authorization);
  assert.deepEqual(await (await device("unsubscribe",apple)).json(),{enabled:false});
  assert.equal((await device("test",apple)).status,409);
});
test("background alert displays and tapping it opens the shared HQ enquiry list", async () => {
  const handlers={}, notices=[], opened=[], messages=[];
  let windows=[], pending;
  const self={location:{origin},registration:{showNotification:async (...args)=>notices.push(args)},clients:{
    matchAll:async()=>windows,openWindow:async url=>opened.push(url)
  },addEventListener:(name,fn)=>handlers[name]=fn};
  vm.runInNewContext(source("hq/sw.js"),{self,URL});
  const event={waitUntil:promise=>pending=promise,notification:{close(){}}};
  handlers.push(event); await pending;
  assert.equal(notices.length,1);
  handlers.notificationclick(event); await pending;
  assert.deepEqual(opened,["/hq/#enquiries"]);
  windows=[{url:origin+"/hq/",focus:async()=>{},postMessage:m=>messages.push(m.type)}];
  handlers.notificationclick(event); await pending;
  assert.deepEqual(messages,["open-enquiries"]);
});
