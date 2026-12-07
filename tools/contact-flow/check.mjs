import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

const site = "https://swaymark.pages.dev";
const emailAction = "https://formsubmit.co/swaymark.studio@gmail.com";
const hqAction = "https://glopetsbjaoxutjghgdo.supabase.co/functions/v1/swaymark-public-enquiry";
const challenge = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const testGtm = "https://www.googletagmanager.com/gtm.js?id=GTM-SWAYTEST";
const preview = "https://swaymark-preview.pages.dev";
const root = new URL("../../", import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function fixture(t, { widget = true, hq = "saved", javascript = true, width = 1280, analytics = false } = {}) {
  const context = await browser.newContext({ javaScriptEnabled: javascript, reducedMotion: "reduce", serviceWorkers: "block", viewport: { width, height: 850 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const emailPosts = [], hqPosts = [], tagRequests = [], errors = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  page.on("pageerror", error => errors.push(error.message));
  // Intercept every request, including native POST navigations. No test contacts a live provider.
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.url() === emailAction) {
      assert.equal(req.method(), "POST");
      const form = new URLSearchParams(req.postData());
      emailPosts.push(form);
      const next = form.get("_next");
      assert.match(next, /^https:\/\/swaymark\.pages\.dev\/thanks(?:#enquiry-confirmation=[a-f0-9-]{36})?$/);
      return route.fulfill({ contentType: "text/html", body: `<title>Email provider</title><a href="${next}">Finish spam check</a>` });
    }
    if (req.url() === hqAction) {
      hqPosts.push(req.postDataJSON());
      if (hq === "pending") await gate;
      if (hq === "offline") return route.abort("failed");
      return route.fulfill({ status: hq === "reject" ? 503 : 201, json: { synced: hq !== "reject" } });
    }
    if (req.url() === challenge) {
      if (!widget) return route.abort("failed");
      return route.fulfill({ contentType: "application/javascript", body:
        'window.turnstile = {render(el, options) { window.verification = options; options.callback("test-token"); return "widget"; }, reset() {} };'
      });
    }
    if (req.url() === testGtm && analytics) {
      tagRequests.push(req.url());
      return route.fulfill({ contentType: "application/javascript", body: 'document.cookie = "_ga_TEST=sample; Path=/; Secure";' });
    }
    if (url.origin !== site && url.origin !== preview) throw Error("Unexpected network request: " + url);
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
  return { page, emailPosts, hqPosts, tagRequests, release, errors };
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

test("dedicated service pages preselect the matching mobile enquiry", async t => {
  const { page, emailPosts, hqPosts, errors } = await fixture(t, { width: 375 });
  for (const [slug, service] of [["web-design", "website"], ["seo", "seo"]]) {
    const destination = `/contact?service=${service}#project-enquiry`;
    await page.goto(`${site}/services/${slug}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator(`main a[href="${destination}"]`).first().click();
    assert.equal(page.url(), site + destination);
    assert.equal(await page.locator("#service option:checked").getAttribute("data-service"), service);
    assert.equal(await page.locator("#project-enquiry").count(), 1);
  }
  assert.deepEqual([emailPosts, hqPosts, errors], [[], [], []]);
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

for (const hq of ["saved", "reject", "offline", "pending"]) {
  test("one email handoff when HQ is " + hq, async t => {
    const { page, emailPosts, hqPosts, release, errors } = await fixture(t, { hq });
    await page.goto(site + "/contact");
    await page.waitForFunction(() => window.verification);
    await fillEnquiry(page);
    if (hq === "pending") await page.clock.install();
    const request = page.waitForRequest(hqAction);
    const navigation = page.waitForURL(emailAction);
    // The second requestSubmit simulates a repeated submit during the first attempt.
    await page.evaluate(() => { const f = document.querySelector("form"); f.requestSubmit(); f.requestSubmit(); });
    await request;
    if (hq === "pending") {
      assert.equal(await submit(page).isDisabled(), true);
      assert.equal(await page.getByLabel("Your email").isDisabled(), true);
      await page.clock.fastForward(9100);
    }
    try { await navigation; } finally { release(); }
    assert.equal(hqPosts.length, 1);
    assert.equal(hqPosts[0].consent, true);
    assert.equal(hqPosts[0].turnstileToken, "test-token");
    assert.equal(emailPosts.length, 1);
    for (const field of ["name", "email", "business", "service", "timeframe", "message"]) {
      assert.equal(emailPosts[0].get(field), hqPosts[0][field]);
    }
    assert.equal(emailPosts[0].get("_next"), site + "/thanks");
    assert.deepEqual(errors, []);
  });
}

for (const mode of ["without JavaScript", "with the widget blocked", "with an expired check"]) {
  test("native email and validation " + mode, async t => {
    const { page, hqPosts, emailPosts } = await fixture(t, {
      javascript: mode !== "without JavaScript", widget: mode !== "with the widget blocked"
    });
    await page.goto(site + "/contact");
    await submit(page).click();
    assert.equal(page.url(), site + "/contact");
    await fillEnquiry(page);
    if (mode === "with an expired check") await page.evaluate(() => window.verification["expired-callback"]());
    await Promise.all([page.waitForURL(emailAction), submit(page).click()]);
    assert.equal(hqPosts.length, 0);
    assert.equal(emailPosts.length, 1);
    assert.equal(emailPosts[0].get("service"), "New website");
    assert.equal(emailPosts[0].get("privacy_ack"), "on");
  });
}

test("direct email and manual copy retain the project when clipboard access fails", async t => {
  const { page, emailPosts, hqPosts } = await fixture(t);
  await page.goto(site + "/contact");
  await fillEnquiry(page);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText() { throw Error("denied"); } } }));
  await page.getByText("Having trouble sending the form?").click();
  await page.getByRole("button", { name: "Copy project details" }).click();
  const copied = await page.getByLabel("Project details to copy").inputValue();
  assert.ok(copied.includes("Project: Please scope a mobile-friendly service page."));
  assert.ok(!copied.includes("token") && !copied.includes("privacy_ack"));
  assert.equal(await page.locator(".enquiry-alternative a").first().getAttribute("href"), "mailto:swaymark.studio@gmail.com");
  assert.equal(emailPosts.length + hqPosts.length, 0);
});

test("leaving during HQ sync cancels the handoff and restores the form on return", async t => {
  const { page, emailPosts, release } = await fixture(t, { hq: "pending" });
  await page.goto(site + "/contact");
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
  assert.equal(emailPosts.length, 0);
  await Promise.all([page.waitForURL(emailAction), submit(page).click()]);
  assert.equal(emailPosts.length, 1);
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

for (const widget of [true, false]) {
  test(`only the provider return records one lead when the HQ widget is ${widget ? "ready" : "blocked"}`, async t => {
    const { page, emailPosts, errors } = await fixture(t, { analytics: true, widget });
    await page.goto(site + "/thanks");
    await allowAnalytics(page);
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    await page.goto(site + "/contact");
    if (widget) await page.waitForFunction(() => window.verification);
    await fillEnquiry(page);
    await Promise.all([page.waitForURL(emailAction), submit(page).click()]);
    assert.equal(emailPosts.length, 1);
    const confirmation = emailPosts[0].get("_next");
    assert.match(confirmation, /\/thanks#enquiry-confirmation=[a-f0-9-]{36}$/);

    await page.getByRole("link", { name: "Finish spam check" }).click();
    await page.waitForFunction(() => window.dataLayer?.some(entry => entry.event === "generate_lead"));
    assert.equal(page.url(), site + "/thanks");
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view", "generate_lead"]);
    await page.reload();
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    await page.goto(site + "/about");
    await page.goto(confirmation);
    assert.deepEqual(await analyticsEvents(page), ["gtm.js", "page_view"]);
    assert.deepEqual(errors, []);
  });
}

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
