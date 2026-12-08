// SWAYMARK HQ: protected public lead intake (owner only). Requires Turnstile.
// Deploy with verify_jwt=false. Supabase injects the deployed project URL and API keys.
// Set SWAYMARK_HQ_OWNER_ID to the HQ owner account's UUID in that project.
import { notifyBusinessInbox } from "./gmail.js";

const ORIGIN="https://swaymark.pages.dev";
const OWNER_ID = (Deno.env.get("SWAYMARK_HQ_OWNER_ID") ?? "").trim().toLowerCase();
const API = projectApi(Deno.env.get("SUPABASE_URL"));
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PROJECT_CONFIGURED = Boolean(API && OWNER_ID.length === 36 && UUID.test(OWNER_ID));
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEAD={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type, authorization, apikey","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Max-Age":"600","Vary":"Origin","Cache-Control":"no-store"};
const clean=(v,n=200)=>typeof v==="string"?v.trim().slice(0,n):"";
function response(status,obj){return Response.json(obj,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex",...HEAD}});}
async function bodyJson(req){
 if(Number(req.headers.get("content-length")||0)>12000)throw Error("large");
 if(!req.body)throw Error("empty");
 const reader=req.body.getReader(),decoder=new TextDecoder();let raw="",size=0;
 try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>12000){await reader.cancel();throw Error("large");}raw+=decoder.decode(r.value,{stream:true});}raw+=decoder.decode();return JSON.parse(raw);}
 finally{try{reader.releaseLock();}catch{}}
}
function projectApi(value) {
 if (!value) return "";
 try {
  const url = new URL(value);
  const isLocal = url.protocol === "http:" && ["kong", "localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !isLocal) return "";
  return url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash ? url.origin : "";
 } catch { return ""; }
}
function projectKey(dictionaryName, legacyName, prefix) {
 let key;
 try { key = JSON.parse(Deno.env.get(dictionaryName) || "{}")?.default; }
 catch { /* The legacy key can still be available. */ }
 if (typeof key === "string" && key.startsWith(prefix) && key.length > prefix.length && /^[A-Za-z0-9_-]+$/.test(key)) return key;
 const legacy = Deno.env.get(legacyName);
 return legacy && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(legacy) ? legacy : "";
}
function serviceKey() {
 return projectKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY", "sb_secret_");
}
function serviceHeaders(key, existing) {
 const headers = new Headers(existing);
 headers.set("apikey", key);
 // Legacy service_role keys are JWTs; new Supabase secret keys use apikey alone.
 if (key.startsWith("eyJ")) headers.set("Authorization", "Bearer " + key);
 return headers;
}

// Payload-free Web Push (RFC 8030/8292). Client details never leave the workspace.
function base64url(bytes) {
 return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function pushEndpoint(value) {
 if (typeof value !== "string" || value.length > 2048) return null;
 try {
  const u = new URL(value);
  const allowed = /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)+notify\.windows\.com)$/;
  return u.protocol === "https:" && !u.port && !u.username && !u.password && !u.hash && u.pathname !== "/" && allowed.test(u.hostname) ? u.href : null;
 } catch { return null; }
}
async function pushTable(key, table, query, init = {}) {
 const headers = serviceHeaders(key, init.headers);
 if (init.body) headers.set("Content-Type","application/json");
 const result = await fetch(API+"/rest/v1/"+table+query,{...init,headers,signal:AbortSignal.timeout(6000)});
 if (!result.ok) throw Error("Notification storage returned "+result.status);
 return result;
}
async function signingKeys(key, create = false) {
 const read = async () => (await (await pushTable(key,"swaymark_push_keys","?id=eq.true&select=public_key,private_jwk")).json())[0];
 let saved = await read();
 if (saved || !create) return saved;
 const pair = await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
 const publicKey = base64url(new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey)));
 await pushTable(key,"swaymark_push_keys","?on_conflict=id",{method:"POST",headers:{Prefer:"resolution=ignore-duplicates,return=minimal"},
  body:JSON.stringify({id:true,public_key:publicKey,private_jwk:await crypto.subtle.exportKey("jwk",pair.privateKey)})});
 saved = await read(); // Concurrent first devices must receive the same persisted key.
 if (!saved) throw Error("Notification key unavailable");
 return saved;
}
async function manageDevice(req, body) {
 const bearer = req.headers.get("Authorization");
 if (!bearer?.startsWith("Bearer ")) return response(401,{error:"Please sign in to HQ."});
 const key = serviceKey();
 const publishableKey = projectKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY", "sb_publishable_");
 if (!PROJECT_CONFIGURED || !key || !publishableKey) return response(503,{error:"Notification storage unavailable."});
 try {
  const user = await fetch(API+"/auth/v1/user",{headers:{apikey:publishableKey,Authorization:bearer},signal:AbortSignal.timeout(6000)});
  if (!user.ok) return response(user.status === 401 || user.status === 403 ? 401 : 503,{error:"Could not verify the HQ session."});
  if ((await user.json()).id !== OWNER_ID) return response(403,{error:"This workspace is private."});
  if (body.action === "key") return response(200,{publicKey:(await signingKeys(key,true)).public_key});
  const endpoint = pushEndpoint(body.endpoint);
  if (!endpoint) return response(400,{error:"Unsupported notification service."});
  const filter = "?owner_id=eq."+OWNER_ID+"&endpoint=eq."+encodeURIComponent(endpoint);
  if (body.action === "status") {
   const rows = await (await pushTable(key,"swaymark_push_devices",filter+"&select=created_at")).json();
   return response(200,{enabled:rows.length === 1});
  }
  if (body.action === "test") {
   const rows = await (await pushTable(key,"swaymark_push_devices",filter+"&select=endpoint")).json();
   if (!rows.length) return response(409,{error:"Enable alerts on this device first."});
   const [accepted] = await deliverTo(key,rows);
   return response(accepted ? 200 : 503,{accepted:!!accepted});
  }
  if (body.action === "subscribe") {
   await pushTable(key,"swaymark_push_devices","?on_conflict=endpoint",{method:"POST",headers:{Prefer:"resolution=ignore-duplicates,return=minimal"},body:JSON.stringify({owner_id:OWNER_ID,endpoint})});
  } else if (body.action === "unsubscribe") {
   await pushTable(key,"swaymark_push_devices",filter,{method:"DELETE"});
  } else return response(400,{error:"Unknown device action."});
  return response(200,{enabled:body.action === "subscribe"});
 } catch { return response(503,{error:"Device alerts are temporarily unavailable. Try again."}); }
}
async function notifyDevices(key) {
 const rows = await (await pushTable(key,"swaymark_push_devices","?owner_id=eq."+OWNER_ID+"&select=endpoint")).json();
 if (rows.length) await deliverTo(key,rows);
}
async function providerAuthorization(key,keys,signingKey,audience) {
 const now = Math.floor(Date.now()/1000);
 const query = "?audience=eq."+encodeURIComponent(audience);
 const read = async () => (await (await pushTable(key,"swaymark_push_tokens",query+"&select=vapid_header,expires_at")).json())[0];
 const saved = await read();
 if (saved && saved.expires_at > now + 300) return saved.vapid_header;
 const encoder = new TextEncoder();
 const part = value => base64url(encoder.encode(JSON.stringify(value)));
 const expires = now + 12 * 3600;
 const token = part({typ:"JWT",alg:"ES256"})+"."+part({aud:audience,exp:expires,sub:"mailto:swaymark.studio@gmail.com"});
 const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},signingKey,encoder.encode(token));
 const authorization = "vapid t="+token+"."+base64url(new Uint8Array(signature))+", k="+keys.public_key;
 // APNs requires reusing the provider token across invocations. Re-read the winner of concurrent writes.
 const payload = {audience,vapid_header:authorization,expires_at:expires};
 if (saved) {
  await pushTable(key,"swaymark_push_tokens",query+"&expires_at=eq."+saved.expires_at,{method:"PATCH",body:JSON.stringify(payload)});
 } else {
  await pushTable(key,"swaymark_push_tokens","?on_conflict=audience",{method:"POST",headers:{Prefer:"resolution=ignore-duplicates,return=minimal"},body:JSON.stringify(payload)});
 }
 return (await read()).vapid_header;
}
async function deliverTo(key,rows) {
 const keys = await signingKeys(key);
 if (!keys) return [];
 const signingKey = await crypto.subtle.importKey("jwk",keys.private_jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
 const authorizations = new Map();
 return Promise.all(rows.map(async row => {
  const endpoint = pushEndpoint(row.endpoint);
  if (!endpoint) return;
  try {
   const audience = new URL(endpoint).origin;
   if (!authorizations.has(audience)) authorizations.set(audience,providerAuthorization(key,keys,signingKey,audience));
   const authorization = await authorizations.get(audience);
   const sent = await fetch(endpoint,{method:"POST",headers:{Authorization:authorization,TTL:"86400",Urgency:"normal"},redirect:"error",signal:AbortSignal.timeout(8000)});
   if (sent.status === 404 || sent.status === 410) {
    await pushTable(key,"swaymark_push_devices","?owner_id=eq."+OWNER_ID+"&endpoint=eq."+encodeURIComponent(endpoint),{method:"DELETE"});
   } else if (!sent.ok) console.warn("Notification provider status",sent.status);
   return sent.ok;
  } catch { console.warn("Notification delivery unavailable"); }
 }));
}
async function saveWebsiteEnquiry(key, submissionId, fields, payload) {
 const input = new TextEncoder().encode(JSON.stringify([ORIGIN, fields]));
 const fingerprint = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
 const url = API + "/rest/v1/swaymark_items";
 const headers = serviceHeaders(key, {"Content-Type":"application/json"});
 headers.set("Prefer", "resolution=ignore-duplicates,return=representation");

 // The primary key decides which concurrent request owns the insert and notifications.
 const inserted = await fetch(url + "?on_conflict=id&select=id", {
  method:"POST", headers, signal:AbortSignal.timeout(6000),
  body:JSON.stringify({id:submissionId, owner_id:OWNER_ID, kind:"enquiries", payload:{...payload, websiteIntakeFingerprint:fingerprint}})
 });
 if (!inserted.ok) throw Error("Enquiry insert unavailable");
 const rows = await inserted.json();
 const receipt = {ok:true, synced:true, submissionId};
 if (Array.isArray(rows) && rows.length === 1 && rows[0].id === submissionId) {
  EdgeRuntime.waitUntil(Promise.all([
   notifyDevices(key).catch(() => console.warn("Device alerts unavailable")),
   notifyBusinessInbox(submissionId).catch(error => console.warn("Business inbox alert unavailable", submissionId, error.message))
  ]));
  return response(201, receipt);
 }
 if (!Array.isArray(rows) || rows.length !== 0) throw Error("Unexpected enquiry insert result");

 // Ignore an unrelated ID collision without returning any of the stored enquiry details.
 const match = new URLSearchParams({
  id:"eq." + submissionId, owner_id:"eq." + OWNER_ID, kind:"eq.enquiries", select:"id",
  "payload->>websiteIntakeFingerprint":"eq." + fingerprint
 });
 headers.delete("Prefer");
 const existing = await fetch(url + "?" + match, {headers, signal:AbortSignal.timeout(6000)});
 if (!existing.ok) throw Error("Enquiry receipt lookup unavailable");
 const matches = await existing.json();
 if (!Array.isArray(matches)) throw Error("Unexpected enquiry receipt result");
 if (matches.length === 1 && matches[0].id === submissionId) return response(200, receipt);
 return response(409, {ok:false,error:"This enquiry reference is already in use."});
}
Deno.serve(async req=>{
 if(req.headers.get("origin")!==ORIGIN)return Response.json({ok:false,error:"Origin not allowed"},{status:403});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:HEAD});
 if(req.method!=="POST")return response(405,{ok:false,error:"Method not allowed"});
 if(!String(req.headers.get("content-type")||"").toLowerCase().startsWith("application/json"))return response(415,{ok:false,error:"JSON required"});
 let b;try{b=await bodyJson(req);}catch(err){return response(err.message==="large"?413:400,{ok:false,error:"Invalid request"});}
 if(!b||typeof b!=="object"||Array.isArray(b))return response(400,{ok:false,error:"Invalid submission"});
 if(new URL(req.url).pathname.endsWith("/devices"))return manageDevice(req,b);
 if(clean(b._honey||b.honey))return response(200,{ok:true});
 if(Object.hasOwn(b,"submissionId") && (typeof b.submissionId!=="string" || !UUID_V4.test(b.submissionId)))return response(400,{ok:false,error:"Invalid enquiry reference"});
 const submissionId=b.submissionId?.toLowerCase();
 const name=clean(b.name,120),email=clean(b.email,180).toLowerCase(),message=clean(b.message,2000),business=clean(b.business,140),service=clean(b.service,120),timeframe=clean(b.timeframe,100),token=clean(b.turnstileToken,2500);
 if(name.length<2||!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)||message.length<10||!service||b.consent!==true||token.length<10)return response(400,{ok:false,error:"Complete the required fields and security check"});
 const secretName=submissionId ? "SWAYMARK_HQ_TURNSTILE_SECRET" : "SWAYMARK_TURNSTILE_SECRET";
 const secret=clean(Deno.env.get(secretName),500);
 if(!secret)return response(503,{ok:false,error:"App intake is not activated"});
 const key=serviceKey();
 if(!PROJECT_CONFIGURED||!key)return response(503,{ok:false,error:"App storage unavailable"});
 let check;try{
 const r=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret,response:token})});
 if(!r.ok)throw Error("unavailable");check=await r.json();
 }catch{return response(503,{ok:false,error:"Security check unavailable"});}
 if(!check?.success||check.hostname!=="swaymark.pages.dev"||check.action!=="swaymark_contact")return response(403,{ok:false,error:"Security check failed"});

 const fields={name,email,business,service,timeframe,message};
 const payload={...fields,source:"Website",status:"New",followup:"",notes:message,consentAt:new Date().toISOString(),sourceWebsite:ORIGIN};
 try{
 if(submissionId)return await saveWebsiteEnquiry(key,submissionId,fields,payload);
 const r=await fetch(API+"/rest/v1/swaymark_items",{method:"POST",headers:serviceHeaders(key,{"Content-Type":"application/json","Prefer":"return=minimal"}),body:JSON.stringify({owner_id:OWNER_ID,kind:"enquiries",payload})});
 if(!r.ok){console.error("Enquiry save status",r.status);return response(503,{ok:false,error:"App sync unavailable"});}
 EdgeRuntime.waitUntil(notifyDevices(key).catch(()=>console.warn("Device alerts unavailable")));
 return response(201,{ok:true,synced:true});
 }catch{return response(503,{ok:false,error:"App sync unavailable"});}
});
