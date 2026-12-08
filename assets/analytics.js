(() => {
  "use strict";

  const config = window.SWAYMARK_CONFIG?.analytics;
  const previewOrigin = "https://codex-swaymark-hq-private-test.swaymark.pages.dev";
  if (!config || location.origin !== previewOrigin ||
      !/^GTM-[A-Z0-9]+$/.test(config.containerId) || !/^G-[A-Z0-9]+$/.test(config.measurementId)) return;

  const path = location.pathname.replace(/\/$/, "").replace(/\.html$/, "");
  if (path !== "/contact" && path !== "/thanks") return;

  const preferenceKey = "swaymark-analytics-consent";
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

  const enquiryConfirmed = preference === "allowed" && path === "/thanks" &&
    document.querySelector("[data-enquiry-receipt][data-enquiry-lead]") !== null;

  function startAnalytics() {
    if (!enquiryConfirmed || tagStarted) return;
    tagStarted = true;
    window[disableKey] = false;
    const dataLayer = window.dataLayer = window.dataLayer || [];
    function gtag() { dataLayer.push(arguments); }
    gtag("consent", "default", {
      analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied"
    });
    gtag("consent", "update", { analytics_storage: "granted" });
    dataLayer.push({ sw_page_location: previewOrigin + "/thanks", sw_page_referrer: previewOrigin + "/contact" });
    dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    dataLayer.push({ event: "page_view" });
    dataLayer.push({ event: "generate_lead" });

    const script = document.createElement("script");
    script.src = `https://www.googletagmanager.com/gtm.js?id=${config.containerId}`;
    script.async = true;
    script.referrerPolicy = "no-referrer";
    document.head.append(script);
  }

  function stopAnalytics() {
    window[disableKey] = true;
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
