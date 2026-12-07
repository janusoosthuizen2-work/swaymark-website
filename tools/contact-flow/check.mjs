import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

const site = "https://swaymark.pages.dev";
const hqAction = "https://glopetsbjaoxutjghgdo.supabase.co/functions/v1/swaymark-public-enquiry";
const challenge = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const testGtm = "https://www.googletagmanager.com/gtm.js?id=GTM-SWAYTEST";
const preview = "https://swaymark-preview.pages.dev";
const root = new URL("../../", import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function fixture(t, { widget = true, replies = ["saved"], javascript = true, width = 1280, analytics = false } = {}) {
  const context = await browser.newContext({ javaScriptEnabled: javascript, reducedMotion: "reduce", serviceWorkers: "block", viewport: { width, height: 850 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const hqPosts = [], tagRequests = [], errors = [], unexpected = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.after(async () => { release(); await context.close(); assert.deepEqual(unexpected, []); });
  page.on("pageerror", error => errors.push(error.message));
  // Intercept every request, including any native form submission or third-party navigation.
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.url() === hqAction) {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() !== "POST" || req.headers()["content-type"] !== "application/json") {
        unexpected.push(`${req.method()} ${req.url()} ${req.headers()["content-type"]}`);
        return route.abort();
      }
      const body = req.postDataJSON();
      const mode = replies[hqPosts.length] ?? "saved";
      hqPosts.push(body);
      if (mode === "offline") return route.abort("failed");
      if (mode === "pending" || mode === "pending save") await gate;
      if (mode === "pending") return route.abort("failed").catch(() => {});
      const confirmed = { ok: true, synced: true, submissionId: body.submissionId };
      const outcomes = {
        saved: { status: 201, json: confirmed },
        "pending save": { status: 201, json: confirmed },
        replay: { status: 200, json: confirmed },
        rejected: { status: 503, json: { ok: false, error: "Unavailable" } },
        conflict: { status: 409, json: { ok: false, error: "Different details" } },
        honeypot: { status: 200, json: { ok: true } },
        "missing ID": { status: 200, json: { ok: true, synced: true } },
        "wrong ID": { status: 201, json: { ...confirmed, submissionId: "17f0eae6-554a-4d67-981c-915495cf4208" } },
        "wrong status": { status: 202, json: confirmed },
        malformed: { status: 200, contentType: "application/json", body: "<h1>Unexpected response</h1>" }
      };
      return route.fulfill({ ...outcomes[mode], headers });
    }
    if (req.url() === challenge) {
      if (!widget) return route.abort("failed");
      return route.fulfill({ contentType: "application/javascript", body:
        `let verifiedAttempts = 0;
         function verify() { window.verification.callback("test-token-" + ++verifiedAttempts); }
         window.turnstile = {
           render(el, options) { window.verification = options; verify(); return "widget"; },
           reset() { if (!window.deferVerification) verify(); }
         };`
      });
    }
    if (req.url() === testGtm && analytics) {
      tagRequests.push(req.url());
      return route.fulfill({ contentType: "application/javascript", body: 'document.cookie = "_ga_TEST=sample; Path=/; Secure";' });
    }
    if (req.method() !== "GET" || (url.origin !== site && url.origin !== preview)) {
      unexpected.push(`${req.method()} ${req.url()}`);
      return route.abort();
    }
    if (url.pathname === "/assets/config.js") {
      const body = await readFile(new URL("assets/config.js", root), "utf8");
      const ids = analytics ? { containerId: "GTM-SWAYTEST", measurementId: "G-SWAYTEST" } : { containerId: "", measurementId: "" };
      return route.fulfill({ contentType: "application/javascript", body: body +
        `\nObject.assign(window.SWAYMARK_CONFIG.analytics, ${JSON.stringify(ids)});` });
    }
    let path = url.pathname.slice(1);
    if (!path || path.endsWith("/")) path += "index";
    if (!path.includes(".")) path += ".html";
    return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
  });
  return { page, hqPosts, tagRequests, release, errors };
}

async function fillEnquiry(page) {
  await page.getByLabel("Your name").fill("Test Customer");
  await page.getByLabel("Your email").fill("test@example.invalid");
  await page.getByLabel("Business / brand name").fill("Test Studio");
  await page.getByLabel("How can I help?").selectOption({ label: "New website" });
  await page.getByLabel("Tell me about your project").fill("Please scope a mobile-friendly service page.");
  await page.getByRole("checkbox").check();
}
const submit = page => page.getByRole("button", { name: "Send enquiry" });
const form = page => page.locator("[data-enquiry-form]");
const status = page => page.locator("[data-enquiry-status]");
const receiptHeading = (page, state) => page.locator(`h1 [data-enquiry-${state}]`);
const waitForFormReady = page => page.waitForFunction(() => !document.querySelector("[data-enquiry-form] button[type=submit]").disabled);
const confirm = page => Promise.all([page.waitForURL(site + "/thanks"), submit(page).click()]);

test("dedicated service pages preselect the matching mobile enquiry", async t => {
  const { page, hqPosts, errors } = await fixture(t, { width: 375 });
  for (const [slug, service] of [["web-design", "website"], ["seo", "seo"]]) {
    const destination = `/contact?service=${service}#project-enquiry`;
    await page.goto(`${site}/services/${slug}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator(`main a[href="${destination}"]`).first().click();
    assert.equal(page.url(), site + destination);
    assert.equal(await page.locator("#service option:checked").getAttribute("data-service"), service);
    assert.equal(await page.locator("#project-enquiry").count(), 1);
  }
  assert.deepEqual([hqPosts, errors], [[], []]);
});

test("homepage quote and all service offers reach a valid, editable selection", async t => {
  const { page, errors } = await fixture(t, { width: 375 });
  await page.goto(site);
  assert.equal(await page.getByRole("button", { name: "Analytics settings" }).count(), 0);
  await page.getByRole("link", { name: "Request a project quote", exact: true }).first().click();
  assert.equal(new URL(page.url()).hash, "#project-enquiry");
  for (const path of ["/", "/services"]) {
    await page.goto(site + path);
    const links = await page.locator('a[href*="?service="]').evaluateAll(items => items.map(a => a.href));
    assert.ok(links.length >= 3);
    for (const link of links) {
      await page.goto(link);
      assert.equal(await page.locator("#service option:checked").getAttribute("data-service"), new URL(link).searchParams.get("service"));
      assert.equal(await page.locator("#project-enquiry").count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  }
  await page.goto(site + "/contact?service=unknown");
  assert.equal(await page.locator("#service").inputValue(), "");
  await page.locator("#service").selectOption({ label: "Website redesign" });
  assert.equal(await page.locator("#service").inputValue(), "Website redesign");
  assert.deepEqual(errors, []);
});

test("validation and repeated clicks allow a single HQ request and wait for its receipt", async t => {
  const { page, hqPosts, release, errors } = await fixture(t, { replies: ["pending save"] });
  await page.goto(site + "/contact");
  await page.waitForFunction(() => window.verification);
  await submit(page).click();
  assert.equal(hqPosts.length, 0);
  await fillEnquiry(page);
  const request = page.waitForRequest(hqAction);
  await form(page).evaluate(node => { node.requestSubmit(); node.requestSubmit(); });
  await request;
  assert.equal(page.url(), site + "/contact");
  assert.equal(await submit(page).isDisabled(), true);
  assert.equal(hqPosts.length, 1);
  const [post] = hqPosts;
  assert.match(post.submissionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(post, {
    submissionId: post.submissionId, name: "Test Customer", email: "test@example.invalid", business: "Test Studio",
    service: "New website", timeframe: "", message: "Please scope a mobile-friendly service page.",
    honey: "", consent: true, turnstileToken: "test-token-1"
  });
  const navigation = page.waitForURL(site + "/thanks");
  release();
  await navigation;
  assert.equal(await receiptHeading(page, "received").isVisible(), true);
  assert.deepEqual(errors, []);
});

for (const mode of ["rejected", "offline", "conflict", "honeypot", "missing ID", "wrong ID", "wrong status", "malformed"]) {
  test(`HQ ${mode} leaves the enquiry on the form without counting a lead`, async t => {
    const { page, hqPosts, errors } = await fixture(t, { replies: [mode], analytics: true });
    await page.goto(site + "/contact");
    await allowAnalytics(page);
    await page.waitForFunction(() => window.verification);
    await fillEnquiry(page);
    if (mode === "honeypot") await form(page).evaluate(node => { node.elements.namedItem("_honey").value = "filled"; });
    await Promise.all([page.waitForRequest(hqAction), submit(page).click()]);
    await waitForFormReady(page);
    assert.equal(page.url(), site + "/contact");
    assert.equal(hqPosts.length, 1);
    assert.match(await status(page).textContent(), mode === "conflict" ? /different details/i : /couldn.t confirm/i);
    assert.equal(await page.getByLabel("Tell me about your project").inputValue(), "Please scope a mobile-friendly service page.");
    assert.equal(await page.getByLabel("Your email").inputValue(), "test@example.invalid");
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    await page.goto(site + "/thanks");
    assert.equal(await receiptHeading(page, "unconfirmed").isVisible(), true);
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    assert.deepEqual(errors, []);
  });
}

test("a lost response keeps fields and the same UUID, and a replay needs a new security check", async t => {
  const { page, hqPosts, release, errors } = await fixture(t, { replies: ["pending", "replay"], analytics: true });
  await page.goto(site + "/contact");
  await allowAnalytics(page);
  await page.waitForFunction(() => window.verification);
  await fillEnquiry(page);
  await page.clock.install();
  await Promise.all([page.waitForRequest(hqAction), submit(page).click()]);
  assert.equal(await submit(page).isDisabled(), true);
  await page.clock.fastForward(9100);
  await waitForFormReady(page);
  release();
  assert.equal(page.url(), site + "/contact");
  assert.equal(await page.getByLabel("Your email").inputValue(), "test@example.invalid");
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  await confirm(page);
  assert.equal(hqPosts.length, 2);
  assert.deepEqual(hqPosts[1], { ...hqPosts[0], turnstileToken: "test-token-2" });
  assert.equal(await receiptHeading(page, "received").isVisible(), true);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view", "generate_lead"]);
  await page.reload();
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  assert.deepEqual(errors, []);
});

test("without JavaScript the native form is hidden and direct contact remains available", async t => {
  const { page, hqPosts, errors } = await fixture(t, { javascript: false });
  await page.goto(site + "/contact");
  assert.equal(await form(page).isVisible(), false);
  const fallback = page.locator("[data-enquiry-fallback]");
  assert.equal(await fallback.isVisible(), true);
  assert.equal(await fallback.locator('a[href="mailto:swaymark.studio@gmail.com"]').isVisible(), true);
  assert.equal(await fallback.locator('a[href="tel:0704347735"]').isVisible(), true);
  assert.deepEqual([hqPosts, errors], [[], []]);
});

for (const widget of ["blocked", "expired"]) {
  test(`the ${widget} security check prevents submission without a valid token`, async t => {
    const { page, hqPosts, errors } = await fixture(t, { widget: widget !== "blocked" });
    await page.goto(site + "/contact");
    await fillEnquiry(page);
    if (widget === "expired") {
      await page.waitForFunction(() => window.verification);
      await page.evaluate(() => {
        window.deferVerification = true;
        window.verification["expired-callback"]();
      });
    }
    await submit(page).click();
    assert.equal(page.url(), site + "/contact");
    assert.equal(await page.locator(".enquiry-alternative").getAttribute("open"), "");
    assert.match(await status(page).textContent(), /security|verification|spam check/i);
    assert.deepEqual([hqPosts, errors], [[], []]);
  });
}

test("direct email and manual copy retain the project when clipboard access fails", async t => {
  const { page, hqPosts } = await fixture(t);
  await page.goto(site + "/contact");
  await fillEnquiry(page);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText() { throw Error("denied"); } } }));
  await page.getByText("Having trouble sending the form?").click();
  await page.getByRole("button", { name: "Copy project details" }).click();
  const copied = await page.getByLabel("Project details to copy").inputValue();
  assert.ok(copied.includes("Project: Please scope a mobile-friendly service page."));
  assert.ok(!copied.includes("token") && !copied.includes("privacy_ack"));
  assert.equal(await page.locator(".enquiry-alternative a").first().getAttribute("href"), "mailto:swaymark.studio@gmail.com");
  assert.equal(hqPosts.length, 0);
});

test("leaving during HQ submission restores the form and lets the same attempt retry", async t => {
  const { page, hqPosts, release } = await fixture(t, { replies: ["pending", "replay"] });
  await page.goto(site + "/contact");
  await page.waitForFunction(() => window.verification);
  await fillEnquiry(page);
  const request = page.waitForRequest(hqAction);
  await page.evaluate(() => document.querySelector("form").requestSubmit());
  await request;
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  release();
  assert.equal(await submit(page).isEnabled(), true);
  assert.equal(await page.getByLabel("Your email").isEnabled(), true);
  assert.equal(hqPosts.length, 1);
  await confirm(page);
  assert.equal(hqPosts.length, 2);
  assert.equal(hqPosts[0].submissionId, hqPosts[1].submissionId);
});

const analyticsEvents = page => page.evaluate(() => (window.dataLayer || []).map(entry => entry.event).filter(Boolean));
const allowAnalytics = page => page.getByRole("button", { name: "Allow analytics" }).click();
const declineAnalytics = page => page.getByRole("button", { name: "Decline", exact: true }).click();

test("analytics waits for consent, sanitizes page data, and stops after withdrawal", async t => {
  const { page, tagRequests, errors } = await fixture(t, { analytics: true, width: 375 });
  await page.goto(site + "/contact?email=visitor@example.invalid#project-enquiry", { referer: site + "/services?secret=example" });
  assert.ok(await page.getByRole("heading", { name: "Optional analytics" }).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 0);
  await declineAnalytics(page);
  await page.reload();
  assert.equal(await page.getByRole("heading", { name: "Optional analytics" }).isVisible(), false);
  assert.equal(tagRequests.length, 0);

  await page.goto(site + "/contact?email=visitor@example.invalid#project-enquiry", { referer: site + "/services?secret=example" });
  await page.getByRole("button", { name: "Analytics settings" }).click();
  await allowAnalytics(page);
  await page.waitForFunction(() => document.cookie.includes("_ga_TEST="));
  assert.equal(tagRequests.length, 1);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  const layer = await page.evaluate(() => window.dataLayer);
  assert.equal(layer[0][2].analytics_storage, "denied");
  assert.equal(layer[0][2].ad_storage, "denied");
  assert.deepEqual(layer[1][2], { analytics_storage: "granted" });
  assert.deepEqual(layer[2], { sw_page_location: site + "/contact", sw_page_referrer: site + "/services" });
  await page.evaluate(() => window.addEventListener("click", event => event.preventDefault()));
  await page.locator('a[href^="mailto:"]').first().click();
  await page.locator('a[href^="tel:"]').first().click();
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view", "email_click", "phone_click"]);

  await page.getByRole("button", { name: "Analytics settings" }).click();
  await Promise.all([page.waitForEvent("load"), declineAnalytics(page)]);
  assert.equal(await page.evaluate(() => document.cookie.includes("_ga_TEST=")), false);
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 1);
  assert.deepEqual(errors, []);
});

test("campaign analytics keeps only a complete approved source, medium and campaign after consent", async t => {
  const { page, tagRequests, errors } = await fixture(t, { analytics: true });
  const approved = "utm_source=linkedin&utm_medium=social&utm_campaign=website_launch";
  const untracked = "service=website&email=private%40example.invalid&gclid=private-click-id&utm_content=private-content";
  const entry = `${site}/contact?${untracked}&${approved}#private-fragment`;
  const pageData = () => page.evaluate(() => window.dataLayer.find(value => value.sw_page_location));

  await page.goto(entry);
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 0);
  await declineAnalytics(page);
  await page.reload();
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 0);
  await page.getByRole("button", { name: "Analytics settings" }).click();
  await allowAnalytics(page);
  assert.equal((await pageData()).sw_page_location, `${site}/contact?${approved}`);
  assert.equal(await page.locator("#service option:checked").getAttribute("data-service"), "website");

  const accepted = [
    ["instagram", "social", "seo_improvements"],
    ["facebook", "social", "website_care"],
    ["outreach", "email", "website_launch"],
    ["whatsapp", "referral", "seo_improvements"],
    ["partner", "referral", "website_care"]
  ];
  for (const [source, medium, campaign] of accepted) {
    const query = `utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}`;
    await page.goto(`${site}/services?${query}&${untracked}#seo`, { referer: entry.split("#")[0] });
    assert.deepEqual(await pageData(), {
      sw_page_location: `${site}/services?${query}`,
      sw_page_referrer: `${site}/contact`
    });
  }

  const rejected = [
    "utm_source=linkedin&utm_medium=social",
    "utm_source=linkedin&utm_medium=email&utm_campaign=website_launch",
    "utm_source=unlisted&utm_medium=social&utm_campaign=website_launch",
    "utm_source=linkedin&utm_medium=social&utm_campaign=private%40example.invalid",
    "utm_source=linkedin&utm_medium=social&utm_campaign=Website_Launch",
    `${approved}&utm_source=linkedin`,
    `${approved}&utm_medium=email`,
    `${approved}&utm_campaign=seo_improvements`
  ];
  for (const query of rejected) {
    await page.goto(`${site}/services?${query}&${untracked}#private-fragment`);
    assert.equal((await pageData()).sw_page_location, `${site}/services`);
  }
  assert.deepEqual(errors, []);
});

for (const [path, campaign] of [
  ["/services/web-design", "utm_source=linkedin&utm_medium=social&utm_campaign=website_launch"],
  ["/services/seo", "utm_source=outreach&utm_medium=email&utm_campaign=seo_improvements"]
]) {
  test(`${path} sends one tagged page view after consent`, async t => {
    const { page, tagRequests, errors } = await fixture(t, { analytics: true });
    const landingUrl = `${site}${path}?${campaign}`;
    await page.goto(`${landingUrl}&utm_content=excluded#gated-note`);
    assert.deepEqual(await analyticsEvents(page), []);
    assert.equal(tagRequests.length, 0);

    await declineAnalytics(page);
    await page.reload();
    assert.deepEqual(await analyticsEvents(page), []);
    assert.equal(tagRequests.length, 0);

    await page.getByRole("button", { name: "Analytics settings" }).click();
    await allowAnalytics(page);
    await page.waitForFunction(() => document.cookie.includes("_ga_TEST="));
    assert.equal(tagRequests.length, 1);
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    const pageLocation = await page.evaluate(() => window.dataLayer.find(value => value.sw_page_location).sw_page_location);
    assert.equal(pageLocation, landingUrl);
    assert.deepEqual(errors, []);
  });
}

test("only a confirmed HQ save records one consented lead", async t => {
  const { page, hqPosts, errors } = await fixture(t, { analytics: true });
  await page.goto(site + "/thanks");
  await allowAnalytics(page);
  assert.equal(await receiptHeading(page, "unconfirmed").isVisible(), true);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  await page.goto(site + "/contact");
  await page.waitForFunction(() => window.verification);
  await fillEnquiry(page);
  await confirm(page);
  assert.equal(hqPosts.length, 1);
  assert.equal(await receiptHeading(page, "received").isVisible(), true);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view", "generate_lead"]);
  assert.deepEqual(await page.evaluate(() => window.dataLayer.find(entry => entry.event === "generate_lead")), { event: "generate_lead" });
  await page.reload();
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  await page.goto(site + "/about");
  await page.goto(site + "/thanks");
  assert.equal(await receiptHeading(page, "unconfirmed").isVisible(), true);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  assert.deepEqual(errors, []);
});

test("a confirmed HQ save without analytics consent is never counted retroactively", async t => {
  const { page, hqPosts, tagRequests, errors } = await fixture(t, { analytics: true });
  await page.goto(site + "/contact");
  await declineAnalytics(page);
  await page.waitForFunction(() => window.verification);
  await fillEnquiry(page);
  await confirm(page);
  assert.equal(hqPosts.length, 1);
  assert.equal(await receiptHeading(page, "received").isVisible(), true);
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 0);
  await page.getByRole("button", { name: "Analytics settings" }).click();
  await allowAnalytics(page);
  assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
  assert.deepEqual(errors, []);
});

test("preview and private routes never load the analytics integration", async t => {
  const { page, tagRequests } = await fixture(t, { analytics: true });
  await page.goto(preview);
  assert.equal(await page.getByRole("button", { name: "Analytics settings" }).count(), 0);
  await page.goto(site);
  await allowAnalytics(page);
  await page.waitForFunction(() => document.cookie.includes("_ga_TEST="));
  await page.goto(site + "/hq/");
  assert.equal(await page.getByRole("button", { name: "Analytics settings" }).count(), 0);
  assert.deepEqual(await analyticsEvents(page), []);
  assert.equal(tagRequests.length, 1);
});
