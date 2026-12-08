import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {webcrypto} from "node:crypto";
import {test} from "node:test";
import vm from "node:vm";

const source = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const origin = "https://swaymark.pages.dev";
const project = "https://example-hq-project.supabase.co";
const owner = "00000000-0000-4000-8000-000000000001";
const secretKey = "sb_secret_mock-api-key";
const publishableKey = "sb_publishable_mock-api-key";
const runtimeEnv = {
  SUPABASE_URL: project + "/",
  SWAYMARK_HQ_OWNER_ID: owner,
  SUPABASE_SECRET_KEYS: JSON.stringify({default:secretKey}),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({default:publishableKey}),
  SWAYMARK_TURNSTILE_SECRET: "mock-legacy-turnstile",
  SWAYMARK_HQ_TURNSTILE_SECRET: "mock-hq-turnstile"
};
const functionPath = "/functions/v1/swaymark-public-enquiry";
const enquiry = {name:"Example",email:"sample@example.invalid",message:"Example private enquiry",service:"Website",consent:true,turnstileToken:"mocked-token"};

function loadIntake(fetch, pending, notifyBusinessInbox, runtimeConsole = console, envOverrides = {}) {
  const env = {...runtimeEnv, ...envOverrides};
  const script = source("supabase/functions/swaymark-public-enquiry/index.ts");
  const gmailImport = 'import { notifyBusinessInbox } from "./gmail.js";';
  assert.ok(script.includes(gmailImport));
  let handler;
  vm.runInNewContext(script.replace(gmailImport, ""), {
    URL,URLSearchParams,Response,Headers,TextDecoder,TextEncoder,AbortSignal,btoa,crypto:webcrypto,
    console:runtimeConsole,fetch,notifyBusinessInbox,
    Deno:{env:{get:name=>env[name]},serve:f=>handler=f},
    EdgeRuntime:{waitUntil:p=>pending.push(p)}
  });
  return (suffix,body,bearer,requestOrigin=origin) => handler(new Request(project+functionPath+suffix,{
    method:"POST",headers:{origin:requestOrigin,"content-type":"application/json",...(bearer && {Authorization:"Bearer "+bearer})},body:JSON.stringify(body)
  }));
}

test("only the owner can enrol, a saved lead triggers signed private alerts, and testing never adds a lead", async () => {
  const devices = new Map(), tokens = new Map(), sends = [], leads = [], pending = [], emails = [];
  let keys;
  const fakeFetch = async (input, init={}) => {
    const url = new URL(input);
    const row = init.body && JSON.parse(init.body);
    if (url.pathname === "/auth/v1/user") {
      assert.equal(url.origin, project);
      assert.equal(init.headers.apikey, publishableKey);
      if (init.headers.Authorization === "Bearer former-project") return new Response(null,{status:401});
      return Response.json({id:init.headers.Authorization === "Bearer owner" ? owner : "other"});
    }
    if (url.pathname.startsWith("/rest/v1/")) {
      assert.equal(url.origin, project);
      assert.equal(init.headers.get("apikey"), secretKey);
      assert.equal(init.headers.has("Authorization"), false);
    }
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
  const post = loadIntake(fakeFetch,pending,async (...args)=>emails.push(args));
  const device = (action,endpoint) => post("/devices",{action,endpoint},"owner");
  assert.equal((await post("/devices",{action:"key"})).status,401);
  assert.equal((await post("/devices",{action:"key"},"other")).status,403);
  assert.equal((await post("/devices",{action:"key"},"former-project")).status,401);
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
  const lead = await post("",enquiry);
  assert.equal(lead.status,201);
  assert.deepEqual(await lead.json(),{ok:true,synced:true});
  await Promise.all(pending);
  assert.equal(leads.length,1);
  assert.equal(leads[0].owner_id, owner);
  assert.equal(devices.get(apple).owner_id, owner);
  assert.equal(Object.hasOwn(leads[0],"id"),false);
  assert.equal(Object.hasOwn(leads[0].payload,"websiteIntakeFingerprint"),false);
  assert.deepEqual(emails,[]);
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

test("confirmed website enquiries save once under concurrency and scope receipts to the original intake", async () => {
  const records = new Map(), emailAlerts = [], pending = [], warnings = [];
  let writes = 0, lookups = 0, pushChecks = 0, verified = 0;
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "challenges.cloudflare.com") {
      const {response:token} = JSON.parse(init.body);
      verified++;
      return Response.json({success:token!=="invalid-token",hostname:"swaymark.pages.dev",action:"swaymark_contact"});
    }
    if (url.pathname === "/rest/v1/swaymark_push_devices") {
      pushChecks++;
      return Response.json([]);
    }
    assert.equal(url.pathname,"/rest/v1/swaymark_items");
    assert.equal(url.origin, project);
    assert.equal(init.headers.get("apikey"), secretKey);
    assert.equal(init.headers.has("Authorization"), false);
    assert.equal(url.searchParams.get("select"),"id");
    if (init.method === "POST") {
      assert.equal(init.headers.get("Prefer"),"resolution=ignore-duplicates,return=representation");
      assert.equal(url.searchParams.get("on_conflict"),"id");
      const row = JSON.parse(init.body);
      assert.equal(row.owner_id,owner);
      assert.equal(row.kind,"enquiries");
      if (records.has(row.id)) return Response.json([],{status:201});
      records.set(row.id,row);
      writes++;
      return Response.json([{id:row.id}],{status:201});
    }
    lookups++;
    assert.equal(url.searchParams.get("owner_id"),"eq."+owner);
    assert.equal(url.searchParams.get("kind"),"eq.enquiries");
    assert.equal(init.headers.has("Prefer"),false);
    const row = records.get(url.searchParams.get("id").slice(3));
    const sameIntake = row?.owner_id===owner && row.kind==="enquiries" &&
      url.searchParams.get("payload->>websiteIntakeFingerprint")==="eq."+row.payload.websiteIntakeFingerprint;
    return Response.json(sameIntake ? [{id:row.id}] : []);
  };
  const post = loadIntake(fetch,pending,async (...args)=>{
    emailAlerts.push(args);
    throw Error("test delivery failed");
  },{warn:message=>warnings.push(message)});
  const submissionId = "2f5b93bd-d8e5-4ba3-925c-06104d3acd64";
  const body = {...enquiry,submissionId};
  const receipt = {ok:true,synced:true,submissionId};

  assert.equal((await post("",body,undefined,"https://other.example")).status,403);
  assert.equal((await post("",{...body,submissionId:"not-a-uuid"})).status,400);
  const honeypot = await post("",{...body,honey:"bot"});
  assert.equal(honeypot.status,200);
  assert.deepEqual(await honeypot.json(),{ok:true});
  assert.equal(verified,0);
  assert.equal(writes,0);

  const replies = await Promise.all([
    post("",body),
    post("",{...body,email:" SAMPLE@EXAMPLE.INVALID ",submissionId:submissionId.toUpperCase(),turnstileToken:"replacement-token"})
  ]);
  assert.deepEqual(replies.map(reply=>reply.status).sort(),[200,201]);
  for (const reply of replies) assert.deepEqual(await reply.json(),receipt);
  assert.equal(verified,2);
  assert.equal(writes,1);
  assert.equal(lookups,1);

  const saved = records.get(submissionId);
  assert.match(saved.payload.websiteIntakeFingerprint,/^[\w-]{43}$/);
  saved.payload.name = "Edited by the owner";
  assert.deepEqual(await (await post("",body)).json(),receipt);
  assert.equal((await post("",{...body,turnstileToken:"invalid-token"})).status,403);
  assert.equal((await post("",{...body,message:"Changed content cannot use the original ID"})).status,409);

  for (const overrides of [{owner_id:"foreign"},{kind:"clients"},{payload:{source:"Website"}}]) {
    records.set(submissionId,{...saved,...overrides});
    const clash = await post("",body);
    assert.equal(clash.status,409);
    assert.deepEqual(await clash.json(),{ok:false,error:"This enquiry reference is already in use."});
  }
  await Promise.all(pending);
  assert.equal(writes,1);
  assert.equal(pushChecks,1);
  assert.deepEqual(emailAlerts,[[submissionId]]);
  assert.deepEqual(warnings,["Business inbox alert unavailable"]);
});

test("unconfigured projects, invalid owners, and public keys in place of admin keys fail before network calls", async () => {
  for (const settings of [
    {SUPABASE_URL:undefined},
    {SUPABASE_URL:"http://example-hq-project.supabase.co"},
    {SUPABASE_URL:project + "/unrelated"},
    {SWAYMARK_HQ_OWNER_ID:undefined},
    {SWAYMARK_HQ_OWNER_ID:"different-owner"},
    {SUPABASE_SECRET_KEYS:JSON.stringify({default:publishableKey})}
  ]) {
    const requests = [], pending = [];
    const post = loadIntake(async url => { requests.push(url); }, pending, async () => {}, console, settings);
    assert.equal((await post("", enquiry)).status, 503);
    assert.equal((await post("/devices", {action:"key"}, "owner")).status, 503);
    assert.deepEqual(requests, []);
    assert.deepEqual(pending, []);
  }
});

test("legacy project keys remain available when modern key dictionaries are absent", async () => {
  const legacyServiceRole = "eyJservice.mock.signature";
  const legacyAnon = "eyJanonymous.mock.signature";
  const pending = [];
  let saved = 0;
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "challenges.cloudflare.com") {
      return Response.json({success:true,hostname:"swaymark.pages.dev",action:"swaymark_contact"});
    }
    assert.equal(url.origin, project);
    if (url.pathname === "/auth/v1/user") {
      assert.equal(init.headers.apikey, legacyAnon);
      assert.equal(init.headers.Authorization, "Bearer owner");
      return Response.json({id:owner});
    }
    assert.equal(init.headers.get("apikey"), legacyServiceRole);
    assert.equal(init.headers.get("Authorization"), "Bearer " + legacyServiceRole);
    if (url.pathname === "/rest/v1/swaymark_items") {
      saved++;
      return new Response(null,{status:201});
    }
    assert.equal(url.pathname, "/rest/v1/swaymark_push_devices");
    return Response.json([]);
  };
  const post = loadIntake(fetch, pending, async () => {}, console, {
    SUPABASE_SECRET_KEYS:undefined, SUPABASE_PUBLISHABLE_KEYS:undefined,
    SUPABASE_SERVICE_ROLE_KEY:legacyServiceRole, SUPABASE_ANON_KEY:legacyAnon
  });
  assert.equal((await post("", enquiry)).status, 201);
  assert.equal((await post("/devices", {action:"status",endpoint:"https://web.push.apple.com/test"}, "owner")).status, 200);
  await Promise.all(pending);
  assert.equal(saved, 1);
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
