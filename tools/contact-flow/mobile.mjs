import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {test} from "node:test";
import {chromium} from "playwright-core";

const appSource = readFileSync(new URL("../../hq/app.js", import.meta.url), "utf8");
const site = appSource.match(/^const HQ_PREVIEW_ORIGIN="([^"]+)";/m)[1];
const hqPage = site + "/hq/#enquiries";
const productionSite = "https://swaymark.pages.dev";
const api = new URL(appSource.match(/^const API="([^"]+)";/m)[1]);
const publicKey = appSource.match(/^const KEY="([^"]+)";/m)[1];
const sessionKey = "swaymark_hq_auth_v3:" + api.hostname;
const csp = readFileSync(new URL("../../_headers", import.meta.url), "utf8")
  .match(/^  Content-Security-Policy: (.+)$/m)[1];
const enquiry = {id:"qa",kind:"enquiries",created_at:"2026-11-30",payload:{name:"Phone and desktop QA",status:"New"}};

function serveAsset(route, url) {
  assert.ok([site, productionSite].includes(url.origin));
  const documentPaths = new Map([["/hq/", "hq/index.html"], ["/hq/setup", "hq/setup.html"]]);
  const documentPath = documentPaths.get(url.pathname);
  const path = documentPath || url.pathname.slice(1);
  const headers = documentPath ? {"content-security-policy":csp} : undefined;
  return route.fulfill({path:fileURLToPath(new URL("../../" + path, import.meta.url)), headers});
}

test("HQ opens only on its preview origin and discards credentials for old projects", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const context = await browser.newContext();
  const requests = [];
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === site || url.origin === productionSite) return serveAsset(route, url);
    requests.push(request);
    if (url.origin !== api.origin) return route.abort();
    assert.equal(request.headers().apikey, publicKey);
    if (url.pathname === "/auth/v1/token") {
      assert.equal(url.searchParams.get("grant_type"), "password");
      return route.fulfill({json:{
        access_token:"current-access",refresh_token:"current-refresh",expires_in:3600,
        user:{id:"owner",email:"qa@example.invalid"}
      }});
    }
    assert.equal(url.pathname, "/rest/v1/swaymark_items");
    assert.equal(request.headers().authorization, "Bearer current-access");
    return route.fulfill({json:[enquiry]});
  });
  const page = await context.newPage();
  await page.goto(productionSite + "/hq/");
  await page.getByText("This HQ preview is available at its approved address.").waitFor();
  assert.equal(await page.locator("#login").count(), 0);
  assert.equal(await page.evaluate(() => Boolean(window.HQMobile)), false);
  assert.equal(requests.length, 0);
  await page.goto(hqPage);
  await page.evaluate(() => {
    const stale = JSON.stringify({id:"former",access:"obsolete-access",refresh:"obsolete-refresh",expires:0});
    sessionStorage.setItem("swaymark_hq_auth_v2", stale);
    sessionStorage.setItem("swaymark_hq_auth_v3:former-project.supabase.co", stale);
    sessionStorage.setItem("unrelated", "keep");
  });
  await page.reload();
  await page.getByRole("heading", {name:"Welcome back."}).waitFor();
  assert.deepEqual(await page.evaluate(() => ({...sessionStorage})), {unrelated:"keep"});
  assert.equal(requests.length, 0);

  await page.getByLabel("Email").fill("qa@example.invalid");
  await page.getByLabel("Password").fill("fixture-password");
  await page.getByRole("button", {name:"Sign in to SWAYMARK HQ"}).click();
  await page.getByText(enquiry.payload.name, {exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).sort()), [sessionKey, "unrelated"].sort());
  await page.reload();
  await page.getByText(enquiry.payload.name, {exact:true}).waitFor();
  assert.deepEqual(requests.map(request => new URL(request.url()).pathname), [
    "/auth/v1/token", "/rest/v1/swaymark_items", "/rest/v1/swaymark_items"
  ]);
});

test("HQ owner setup verifies the business invite and saves a matching password once", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const context = await browser.newContext();
  const setupUrl = site + "/hq/setup";
  const invite = token => "#access_token=" + token + "&refresh_token=fixture-unused-refresh&type=invite";
  const requests = [];
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === site || url.origin === productionSite) return serveAsset(route, url);
    assert.equal(url.origin, api.origin);
    assert.equal(url.pathname, "/auth/v1/user");
    assert.equal(url.search, "");
    assert.equal(request.headers().apikey, publicKey);
    assert.equal(request.headers().referer, undefined);
    const bearer = request.headers().authorization;
    const valid = bearer === "Bearer owner-fixture-invite";
    requests.push([request.method(), bearer]);
    const email = valid ? "swaymark.studio@gmail.com" : "another-account@example.invalid";
    if (request.method() === "PUT") {
      assert.ok(valid);
      assert.deepEqual(request.postDataJSON(), {password:"fixture-password"});
    }
    return route.fulfill({json:{email}});
  });

  const wrongOrigin = await context.newPage();
  await wrongOrigin.goto(productionSite + "/hq/setup" + invite("owner-fixture-invite"));
  assert.equal(wrongOrigin.url(), productionSite + "/hq/setup");
  assert.equal(await wrongOrigin.locator("#setup-form").isVisible(), false);
  assert.deepEqual(requests, []);

  const wrongAccount = await context.newPage();
  await wrongAccount.goto(setupUrl + invite("other-fixture-invite"));
  await wrongAccount.getByText(/This invitation could not be verified/).waitFor();
  assert.equal(wrongAccount.url(), setupUrl);
  assert.equal(await wrongAccount.locator("#setup-form").isVisible(), false);

  const owner = await context.newPage();
  await owner.goto(setupUrl + "?state=discard" + invite("owner-fixture-invite"));
  await owner.getByText(/Invitation verified/).waitFor();
  assert.equal(owner.url(), setupUrl);
  const label = owner.getByLabel("New password");
  const confirmation = owner.getByLabel("Confirm password");
  const save = owner.getByRole("button", {name:"Save HQ password"});
  await label.fill("fixture-password");
  await confirmation.fill("does-not-match");
  await save.click();
  await owner.getByText("The passwords must match.").waitFor();
  assert.deepEqual(requests, [["GET","Bearer other-fixture-invite"],["GET","Bearer owner-fixture-invite"]]);

  await confirmation.fill("fixture-password");
  await save.click();
  await owner.getByText(/Your HQ password is set/).waitFor();
  assert.deepEqual(requests.at(-1), ["PUT","Bearer owner-fixture-invite"]);
  assert.equal(requests.length, 3);
  assert.equal(await label.inputValue(), "");
  assert.deepEqual(await owner.evaluate(() => [localStorage.length, sessionStorage.length]), [0,0]);
  await owner.reload();
  assert.equal(await owner.locator("#setup-form").isVisible(), false);
  assert.equal(requests.length, 3);
  assert.equal(await owner.getByRole("link", {name:"Go to HQ sign-in"}).getAttribute("href"), "/hq/");
});

test("desktop and phone share one enquiry, and device alerts reconnect after a VAPID key change", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const oldEndpoint = "https://web.push.apple.com/old";
  const newEndpoint = "https://web.push.apple.com/current";
  const devices = new Set([oldEndpoint]), actions = [], errors = [];
  const rows = [structuredClone(enquiry)];
  async function open(width, oldSubscription = false) {
    const ctx = await browser.newContext({viewport:{width,height:850}});
    await ctx.addInitScript(({sessionKey, oldSubscription, oldEndpoint, newEndpoint}) => {
      sessionStorage.setItem(sessionKey, JSON.stringify({id:"owner",email:"qa@example.invalid",access:"test",refresh:"test",expires:Date.now()+3600000}));
      let sub=null;
      const subscription = (endpoint, bytes) => ({
        endpoint, options:{applicationServerKey:Uint8Array.from(bytes).buffer},
        unsubscribe:async()=>{sub=null;return true;}
      });
      if (oldSubscription) sub = subscription(oldEndpoint, [4,0,1]);
      const reg={pushManager:{
        getSubscription:async()=>sub,
        subscribe:async ({applicationServerKey})=>{
          if (sub) throw Error("Existing subscription must be removed first.");
          if (String([...applicationServerKey]) !== "4,0,0") throw Error("Wrong application key.");
          sub = subscription(newEndpoint, applicationServerKey);
          return sub;
        }
      }};
      Object.defineProperty(navigator,"serviceWorker",{value:{register:async()=>reg,ready:Promise.resolve(reg),getRegistration:async()=>reg,addEventListener(){}}});
      Object.defineProperty(window,"PushManager",{value:class{}});
      Object.defineProperty(window,"Notification",{value:{permission:"default",requestPermission:async()=>"granted"}});
    }, {sessionKey, oldSubscription, oldEndpoint, newEndpoint});
    await ctx.route("**/*", async route => {
      const req=route.request(), url=new URL(req.url());
      if (url.pathname==="/rest/v1/swaymark_items") {
        assert.equal(url.origin, api.origin);
        assert.equal(req.headers().apikey, publicKey);
        return route.fulfill({json:rows});
      }
      if (url.pathname.endsWith("/devices")) {
        assert.equal(url.origin, api.origin);
        assert.equal(req.headers().apikey, publicKey);
        assert.equal(req.headers().authorization,"Bearer test");
        const {action,endpoint}=req.postDataJSON(); actions.push([action,endpoint]);
        if (action==="subscribe") devices.add(endpoint);
        if (action==="unsubscribe") devices.delete(endpoint);
        return route.fulfill({json:action==="key"?{publicKey:"BAAA"}:{enabled:devices.has(endpoint)}});
      }
      return serveAsset(route, url);
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror",err=>errors.push(err.message));
    await page.goto(hqPage);
    await page.getByText("Phone and desktop QA",{exact:true}).waitFor();
    return page;
  }
  const desktop=await open(1280), phone=await open(375, true);
  assert.equal(await phone.getByText("Phone and desktop QA",{exact:true}).count(),1);
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  rows[0].payload.name="Shared updated name";
  for (const page of [desktop,phone]) {
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText("Shared updated name",{exact:true}).waitFor();
  }
  await phone.getByRole("button",{name:"Open menu"}).click();
  await phone.locator('[data-nav="settings"]').click();
  await phone.getByText("Turn on alerts again to connect this device to the workspace.").waitFor();
  assert.equal(await phone.getByRole("button",{name:"Send test alert"}).isVisible(), false);
  assert.ok(devices.has(oldEndpoint));
  await phone.getByRole("button",{name:"Turn on alerts"}).click();
  await phone.getByText("Enquiry alerts are on for this device.").waitFor();
  await phone.getByRole("button",{name:"Open menu"}).click();
  await phone.locator('[data-nav="overview"]').click();
  await phone.getByRole("button",{name:"Open menu"}).click();
  const statusCheck = phone.waitForRequest(request => new URL(request.url()).pathname.endsWith("/devices") &&
    request.postDataJSON()?.action === "status");
  await phone.locator('[data-nav="settings"]').click();
  assert.equal((await statusCheck).postDataJSON().endpoint, newEndpoint);
  await phone.getByText("Enquiry alerts are on for this device.").waitFor();
  await phone.getByRole("button",{name:"Send test alert"}).click();
  await phone.getByText(/Test sent/).waitFor();
  await phone.getByRole("button",{name:"Turn off alerts"}).click();
  await phone.getByRole("button",{name:"Turn on alerts"}).waitFor();
  assert.equal(devices.size,0);
  assert.deepEqual(actions.filter(([action])=>!["key","status"].includes(action)), [
    ["unsubscribe",oldEndpoint],["subscribe",newEndpoint],["test",newEndpoint],["unsubscribe",newEndpoint]
  ]);
  assert.equal(rows.length,1);
  assert.deepEqual(errors,[]);
});
