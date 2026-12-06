// Enhance the native FormSubmit form. The email route also works without JavaScript.
(() => {
  "use strict";
  const form = document.querySelector("[data-enquiry-form]");
  if (!form) return;

  const fields = form.elements;
  const serviceKey = new URLSearchParams(window.location.search).get("service");
  const option = Array.from(fields.service.options).find(item => item.dataset.service === serviceKey);
  if (option && !fields.service.value) option.selected = true;

  const copyButton = form.querySelector("[data-copy-enquiry]");
  const copyText = form.querySelector("[data-copy-text]");
  const copyStatus = form.querySelector("[data-copy-status]");
  copyButton.hidden = false;
  copyButton.addEventListener("click", async () => {
    const lines = [
      ["Name", fields.name.value], ["Email", fields.email.value],
      ["Business", fields.business.value], ["Service", fields.service.value],
      ["Timeframe", fields.timeframe.value], ["Project", fields.message.value]
    ].filter(([, value]) => value.trim());
    if (!lines.length) {
      copyText.hidden = true;
      copyStatus.textContent = "Add your project details above, or email Janus directly.";
      return;
    }
    const details = lines.map(([label, value]) => label + ": " + value.trim()).join("\n");
    try {
      await navigator.clipboard.writeText(details);
      copyText.hidden = true;
      copyStatus.textContent = "Project details copied. Paste them into your email to Janus.";
    } catch {
      copyText.value = details;
      copyText.hidden = false;
      copyText.focus();
      copyText.select();
      copyStatus.textContent = "Select and copy the project details below, then paste them into your email.";
    }
  });

  const button = form.querySelector('button[type="submit"]');
  const status = document.createElement("p");
  status.className = "sw-sync-status";
  status.setAttribute("role", "status");
  button.before(status);

  let busy = false;
  let token = "";
  let widgetId;
  let pending = null;
  let retryTimer;
  let lockedFields = [];
  function restoreFields() {
    lockedFields.forEach(field => { field.disabled = false; });
    lockedFields = [];
  }
  function unlock() {
    clearTimeout(retryTimer);
    busy = false;
    button.disabled = false;
  }
  function startEmailHandoff() {
    form.dispatchEvent(new Event("swaymark:email-handoff"));
    status.textContent = "Opening the email form. Complete any spam check to finish sending.";
    // A cancelled external navigation can leave this document open.
    retryTimer = setTimeout(() => {
      unlock();
      status.textContent = "Still here? Try again or use the direct email option below.";
    }, 15000);
  }

  const sync = window.SWAYMARK_CONFIG?.hqSync;
  if (sync?.enabled === true && typeof sync.siteKey === "string" && /^[a-zA-Z0-9_-]{12,150}$/.test(sync.siteKey)) {
    const widget = document.createElement("div");
    widget.className = "sw-sync-captcha";
    widget.setAttribute("aria-label", "Security verification");
    status.before(widget);
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    function useEmail() {
      token = "";
      if (!busy) status.textContent = "You can still send your enquiry through the email form.";
    }
    script.addEventListener("error", useEmail);
    script.addEventListener("load", () => {
      try {
        widgetId = window.turnstile.render(widget, {
          sitekey: sync.siteKey,
          action: "swaymark_contact",
          size: window.matchMedia("(max-width: 480px)").matches ? "compact" : "normal",
          "response-field": false,
          callback: value => { token = value; },
          "expired-callback": useEmail,
          "error-callback": useEmail,
          "timeout-callback": useEmail
        });
      } catch {
        useEmail();
      }
    });
    document.head.append(script);
  }

  window.addEventListener("pagehide", () => {
    pending?.abort();
    pending = null;
    restoreFields();
    clearTimeout(retryTimer);
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    unlock();
    status.textContent = "";
    token = "";
    if (widgetId !== undefined) window.turnstile.reset(widgetId);
  });

  form.addEventListener("submit", async event => {
    if (busy) {
      event.preventDefault();
      return;
    }
    busy = true;
    button.disabled = true;
    if (!token) {
      startEmailHandoff();
      return; // Preserve native POST, including the provider's spam challenge.
    }

    event.preventDefault();
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 9000);
    const verification = token;
    token = ""; // Turnstile tokens are single-use.
    status.textContent = "Submitting your project details…";
    // Keep the email and HQ copies consistent while the visitor waits.
    lockedFields = Array.from(fields).filter(field => field.name && field.type !== "hidden" && !field.disabled);
    lockedFields.forEach(field => { field.disabled = true; });
    try {
      await fetch("https://glopetsbjaoxutjghgdo.supabase.co/functions/v1/swaymark-public-enquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: fields.name.value, email: fields.email.value, business: fields.business.value,
          service: fields.service.value, timeframe: fields.timeframe.value, message: fields.message.value,
          honey: fields._honey.value, consent: fields.privacy_ack.checked, turnstileToken: verification
        }),
        cache: "no-store", signal: controller.signal
      });
    } catch {
      // Network errors and timeouts still proceed to the original email form.
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = null;
        restoreFields();
        startEmailHandoff();
        HTMLFormElement.prototype.submit.call(form);
      }
    }
  });
})();
