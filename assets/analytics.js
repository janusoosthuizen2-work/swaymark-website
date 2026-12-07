(() => {
  "use strict";

  const config = window.SWAYMARK_CONFIG?.analytics;
  if (!config || location.origin !== config.origin ||
      !/^GTM-[A-Z0-9]+$/.test(config.containerId) || !/^G-[A-Z0-9]+$/.test(config.measurementId)) return;

  const pages = new Set([
    "/", "/services", "/services/web-design", "/services/seo",
    "/work", "/about", "/contact", "/privacy", "/terms", "/thanks"
  ]);
  function cleanPath(path) {
    const clean = path.replace(/\/$/, "").replace(/\.html$/, "");
    return !clean || clean === "/index" ? "/" : clean;
  }
  const path = cleanPath(location.pathname);
  if (!pages.has(path)) return;

  const campaignMediums = new Map([
    ["linkedin", "social"], ["instagram", "social"], ["facebook", "social"],
    ["outreach", "email"], ["whatsapp", "referral"], ["partner", "referral"]
  ]);
  const campaignNames = new Set(["website_launch", "seo_improvements", "website_care"]);
  const campaignKeys = ["utm_source", "utm_medium", "utm_campaign"];

  const preferenceKey = "swaymark-analytics-consent";
  const enquiryKey = "swaymark-enquiry-confirmation";
  const confirmationPrefix = "#enquiry-confirmation=";
  const enquiryExpiry = 2 * 60 * 60 * 1000;
  const disableKey = `ga-disable-${config.measurementId}`;

  function savedPreference() {
    try {
      const value = localStorage.getItem(preferenceKey);
      return value === "allowed" || value === "declined" ? value : null;
    } catch {
      return null;
    }
  }
  let preference = savedPreference();
  let tagStarted = false;

  function pageLocationForAnalytics() {
    const pageLocation = location.origin + path;
    const query = new URLSearchParams(location.search);
    if (campaignKeys.some(key => query.getAll(key).length !== 1)) return pageLocation;

    const source = query.get("utm_source");
    const medium = query.get("utm_medium");
    const campaign = query.get("utm_campaign");
    if (campaignMediums.get(source) !== medium || !campaignNames.has(campaign)) return pageLocation;

    const campaignQuery = new URLSearchParams({ utm_source: source, utm_medium: medium, utm_campaign: campaign });
    return `${pageLocation}?${campaignQuery}`;
  }

  function referrerForAnalytics() {
    if (!document.referrer) return "";
    const referrer = new URL(document.referrer);
    if (referrer.origin === location.origin) {
      const referrerPath = cleanPath(referrer.pathname);
      return pages.has(referrerPath) ? referrer.origin + referrerPath : "";
    }
    if (/^https?:$/.test(referrer.protocol) && !/(^|\.)formsubmit\.co$/.test(referrer.hostname)) {
      return referrer.origin + "/";
    }
    return "";
  }

  const form = document.querySelector("[data-enquiry-form]");
  form?.addEventListener("swaymark:email-handoff", () => {
    const destination = form.elements.namedItem("_next");
    destination.value = destination.defaultValue;
    if (preference !== "allowed") return;
    try {
      const token = crypto.randomUUID();
      sessionStorage.setItem(enquiryKey, JSON.stringify({ token, createdAt: Date.now() }));
      destination.value += confirmationPrefix + token;
    } catch {
      // Analytics must leave the default provider return intact if storage is unavailable.
    }
  });

  function consumeConfirmation() {
    if (path !== "/thanks" || !location.hash.startsWith(confirmationPrefix)) return false;
    const token = location.hash.slice(confirmationPrefix.length);
    history.replaceState(history.state, "", location.pathname + location.search);
    try {
      const pending = JSON.parse(sessionStorage.getItem(enquiryKey));
      if (!pending || pending.token !== token) return false;
      sessionStorage.removeItem(enquiryKey);
      const age = Date.now() - pending.createdAt;
      return preference === "allowed" && age >= 0 && age <= enquiryExpiry;
    } catch {
      return false;
    }
  }
  const enquiryConfirmed = consumeConfirmation();

  function startAnalytics() {
    tagStarted = true;
    window[disableKey] = false;
    const dataLayer = window.dataLayer = window.dataLayer || [];
    function gtag() { dataLayer.push(arguments); }
    gtag("consent", "default", {
      analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied"
    });
    gtag("consent", "update", { analytics_storage: "granted" });
    dataLayer.push({ sw_page_location: pageLocationForAnalytics(), sw_page_referrer: referrerForAnalytics() });
    dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    dataLayer.push({ event: "page_view" });
    if (enquiryConfirmed) dataLayer.push({ event: "generate_lead" });

    const script = document.createElement("script");
    script.src = `https://www.googletagmanager.com/gtm.js?id=${config.containerId}`;
    script.async = true;
    script.referrerPolicy = "no-referrer";
    document.head.append(script);
  }

  function stopAnalytics() {
    window[disableKey] = true;
    try { sessionStorage.removeItem(enquiryKey); } catch {}
    document.cookie.split(";").forEach(cookie => {
      const name = cookie.trim().split("=")[0];
      if (/^_ga(?:_[A-Z0-9]+)?$/i.test(name)) {
        document.cookie = `${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax`;
      }
    });
  }

  const panel = document.createElement("section");
  panel.className = "analytics-panel";
  panel.id = "analytics-settings";
  panel.setAttribute("aria-labelledby", "analytics-settings-title");
  panel.tabIndex = -1;
  panel.innerHTML = `
    <div class="container analytics-panel-inner">
      <div>
        <h2 id="analytics-settings-title">Optional analytics</h2>
        <p>Allow analytics cookies to help us understand how people use this site. <a href="/privacy#website-analytics">Privacy notice</a></p>
      </div>
      <div class="analytics-actions">
        <button type="button" class="btn btn-outline" data-analytics-choice="declined">Decline</button>
        <button type="button" class="btn btn-outline" data-analytics-choice="allowed">Allow analytics</button>
      </div>
    </div>`;
  const main = document.querySelector("main");
  main.before(panel);

  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "analytics-settings-link";
  settings.textContent = "Analytics settings";
  settings.setAttribute("aria-controls", panel.id);
  document.querySelector(".footer-bottom").append(settings);

  function showSettings(show) {
    panel.hidden = !show;
    settings.setAttribute("aria-expanded", String(show));
  }
  showSettings(!preference);
  settings.addEventListener("click", () => {
    showSettings(true);
    panel.focus();
  });

  panel.addEventListener("click", event => {
    const choice = event.target.closest("[data-analytics-choice]")?.dataset.analyticsChoice;
    if (!choice) return;
    preference = choice;
    try { localStorage.setItem(preferenceKey, preference); } catch {}
    showSettings(false);
    if (choice === "allowed" && !tagStarted) startAnalytics();
    if (choice === "declined" && tagStarted) {
      stopAnalytics();
      location.reload();
      return;
    }
    main.tabIndex = -1;
    main.focus({ preventScroll: true });
  });

  document.addEventListener("click", event => {
    if (preference !== "allowed" || event.defaultPrevented) return;
    const href = event.target.closest("a[href]")?.getAttribute("href") || "";
    if (href.startsWith("mailto:")) window.dataLayer.push({ event: "email_click" });
    if (href.startsWith("tel:")) window.dataLayer.push({ event: "phone_click" });
  });

  function syncPreference() {
    if (savedPreference() === preference) return;
    if (tagStarted) stopAnalytics();
    location.reload();
  }
  window.addEventListener("storage", event => {
    if (event.key === preferenceKey || event.key === null) syncPreference();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) syncPreference(); });

  if (preference === "allowed") startAnalytics();
})();
