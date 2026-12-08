// SWAYMARK HQ: single-enquiry QA preview. Deploy only as swaymark-enquiry-preview.
// Deploy with verify_jwt=false. Supabase injects the admin key as a server-side secret.
import { timingSafeEqual } from "node:crypto";
import { notifyBusinessInbox } from "./gmail.js";

const HOSTNAME = "codex-swaymark-hq-private-test.swaymark.pages.dev";
const ORIGIN = "https://" + HOSTNAME;
const FUNCTION_PATHS = new Set(["/swaymark-enquiry-preview", "/functions/v1/swaymark-enquiry-preview"]);
const QA_PASSCODE = /^[0-9a-f]{64}$/;
const QA_FIELDS = Object.freeze({
 name: "SWAYMARK E2E TEST - DO NOT ACTION",
 email: "swaymark.studio@gmail.com",
 business: "SWAYMARK E2E TEST - DO NOT ACTION",
 service: "Performance & analytics",
 timeframe: "",
 message: "SWAYMARK E2E TEST - DO NOT ACTION. Synthetic verification of the HQ receipt and enquiry notification. No client work is requested."
});
const OWNER_ID="ceefdeb8-7358-4ece-969a-2505f373d0f5";
const API="https://glopetsbjaoxutjghgdo.supabase.co";
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEAD={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type, authorization, apikey","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Max-Age":"600","Vary":"Origin","Cache-Control":"no-store"};
function response(status,obj){return Response.json(obj,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex",...HEAD}});}
async function bodyJson(req){
 if(Number(req.headers.get("content-length")||0)>12000)throw Error("large");
 if(!req.body)throw Error("empty");
 const reader=req.body.getReader(),decoder=new TextDecoder();let raw="",size=0;
 try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>12000){await reader.cancel();throw Error("large");}raw+=decoder.decode(r.value,{stream:true});}raw+=decoder.decode();return JSON.parse(raw);}
 finally{try{reader.releaseLock();}catch{}}
}
function serviceKey() {
 try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"); }
 catch { return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"); }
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
 const headers = new Headers(init.headers);
 headers.set("apikey",key);
 // Legacy service_role keys are JWTs; new Supabase secret keys use apikey alone.
 if (key.startsWith("eyJ")) headers.set("Authorization","Bearer "+key);
 if (init.body) headers.set("Content-Type","application/json");
 const result = await fetch(API+"/rest/v1/"+table+query,{...init,headers,signal:AbortSignal.timeout(6000)});
 if (!result.ok) throw Error("Notification storage returned "+result.status);
 return result;
}
async function signingKeys(key) {
 const stored = await pushTable(key, "swaymark_push_keys", "?id=eq.true&select=public_key,private_jwk");
 return (await stored.json())[0];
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
 const headers = new Headers({apikey:key, "Content-Type":"application/json"});
 if (key.startsWith("eyJ")) headers.set("Authorization", "Bearer " + key);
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
function validPasscode(value) {
 return typeof value === "string" && value.length === 64 && QA_PASSCODE.test(value);
}

Deno.serve(async req => {
 if (!FUNCTION_PATHS.has(new URL(req.url).pathname)) return response(404, {ok:false,error:"Route not found"});
 if (req.headers.get("origin") !== ORIGIN) return Response.json({ok:false,error:"Origin not allowed"}, {
  status:403,
  headers:{"Cache-Control":"no-store","Vary":"Origin","X-Robots-Tag":"noindex"}
 });
 if (req.method === "OPTIONS") return new Response(null, {status:204,headers:HEAD});
 if (req.method !== "POST") return response(405, {ok:false,error:"Method not allowed"});
 const contentType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
 if (contentType !== "application/json") return response(415, {ok:false,error:"JSON required"});

 let body;
 try {
  body = await bodyJson(req);
 } catch (error) {
  return response(error.message === "large" ? 413 : 400, {ok:false,error:"Invalid request"});
 }
 if (!body || typeof body !== "object" || Array.isArray(body)) {
  return response(400, {ok:false,error:"Invalid submission"});
 }

 const submissionId = Deno.env.get("SWAYMARK_ENQUIRY_QA_ID");
 const passcode = Deno.env.get("SWAYMARK_ENQUIRY_QA_PASSCODE");
 const secret = Deno.env.get("SWAYMARK_HQ_TURNSTILE_SECRET")?.trim();
 if (!submissionId || submissionId.length !== 36 || !UUID_V4.test(submissionId) || !validPasscode(passcode) || !secret) {
  return response(503, {ok:false,error:"Preview intake is not configured"});
 }

 const encoder = new TextEncoder();
 if (
  body.submissionId !== submissionId ||
  !validPasscode(body.qaPasscode) ||
  !timingSafeEqual(encoder.encode(body.qaPasscode), encoder.encode(passcode))
 ) {
  return response(403, {ok:false,error:"Preview authorization failed"});
 }

 const expectedFields = Object.entries(QA_FIELDS).every(([field, value]) => body[field] === value);
 const token = body.turnstileToken;
 if (
  !expectedFields || body.consent !== true || body._honey !== "" || (body.honey !== undefined && body.honey !== "") ||
  typeof token !== "string" || token.length === 0 || token.length > 2048 || token.trim() !== token
 ) {
  return response(400, {ok:false,error:"Submit the configured test fields and complete the security check"});
 }
 const key = serviceKey();
 if (!key) return response(503, {ok:false,error:"App storage unavailable"});

 let check;
 try {
  const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
   method:"POST",
   headers:{"Content-Type":"application/json"},
   signal:AbortSignal.timeout(6000),
   body:JSON.stringify({secret,response:token})
  });
  if (!result.ok) throw Error("Siteverify unavailable");
  check = await result.json();
 } catch {
  return response(503, {ok:false,error:"Security check unavailable"});
 }
 if (check?.success !== true || check.hostname !== HOSTNAME || check.action !== "swaymark_contact") {
  return response(403, {ok:false,error:"Security check failed"});
 }

 // Use only the known synthetic fields. Never store the passcode or Turnstile token.
 const payload = {
  ...QA_FIELDS,
  source:"Website",
  status:"New",
  followup:"",
  notes:QA_FIELDS.message,
  consentAt:new Date().toISOString(),
  sourceWebsite:ORIGIN
 };
 try {
  return await saveWebsiteEnquiry(key, submissionId, QA_FIELDS, payload);
 } catch {
  return response(503, {ok:false,error:"App sync unavailable"});
 }
});
