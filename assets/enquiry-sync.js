// Send enquiries directly to SWAYMARK HQ. Direct email and phone are available without JavaScript.
(() => {
  "use strict";

  const receiptKey = "swaymark-enquiry-receipt";
  const confirmation = document.querySelector("[data-enquiry-receipt]");
  if (confirmation) {
    let receipt;
    try {
      const stored = sessionStorage.getItem(receiptKey);
      sessionStorage.removeItem(receiptKey);
      const candidate = JSON.parse(stored);
      const age = Date.now() - candidate?.savedAt;
      if (age >= 0 && age <= 120000) receipt = candidate;
    } catch {}
    if (!receipt && history.state?.swaymarkEnquiryReceived !== true) return;

    confirmation.querySelectorAll("[data-enquiry-received]").forEach(element => { element.hidden = false; });
    confirmation.querySelectorAll("[data-enquiry-unconfirmed]").forEach(element => { element.hidden = true; });
    if (receipt) {
      try { history.replaceState({ ...history.state, swaymarkEnquiryReceived: true }, ""); } catch {}
      if (receipt.analyticsAllowed === true) confirmation.setAttribute("data-enquiry-lead", "");
    }
    return;
  }

  const form = document.querySelector("[data-enquiry-form]");
  const sync = window.SWAYMARK_CONFIG?.hqSync;
  if (!form || sync?.enabled !== true || !/^[a-zA-Z0-9_-]{12,150}$/.test(sync.siteKey ?? "") ||
      typeof crypto.randomUUID !== "function") return;

  const fields = form.elements;
  const serviceKey = new URLSearchParams(location.search).get("service");
  const serviceOption = Array.from(fields.service.options).find(item => item.dataset.service === serviceKey);
  function preselectService() {
    if (serviceOption && !fields.service.value) serviceOption.selected = true;
  }
  preselectService();

  const fallback = document.querySelector("[data-enquiry-fallback]");
  const alternative = form.querySelector(".enquiry-alternative");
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
  const status = form.querySelector("[data-enquiry-status]");
  const widget = document.createElement("div");
  widget.className = "sw-sync-captcha";
  widget.setAttribute("aria-label", "Security verification");
  status.before(widget);

  const submissionKey = "swaymark-enquiry-submission-id";
  const enquiryUrl = "https://glopetsbjaoxutjghgdo.supabase.co/functions/v1/swaymark-public-enquiry";
  const retryMessage = "I couldn’t confirm that your enquiry was received. Your details are still here. Complete the security check and try again, or email or call Janus below.";
  let submissionId;
  let token = "";
  let widgetId;
  let pending = null;
  let saved = false;
  let lockedFields = [];

  function getSubmissionId() {
    if (submissionId) return submissionId;
    // Keep the ID across uncertain retries and refreshes without storing any enquiry fields.
    try { submissionId = sessionStorage.getItem(submissionKey); } catch {}
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId ?? "")) return submissionId;
    submissionId = crypto.randomUUID();
    try { sessionStorage.setItem(submissionKey, submissionId); } catch {}
    return submissionId;
  }

  function showFailure(message) {
    status.textContent = message;
    alternative.open = true;
  }

  function verificationUnavailable() {
    token = "";
    if (!pending && !saved) showFailure("The security check is unavailable. You can email or call Janus below.");
  }

  function resetVerification() {
    token = "";
    if (widgetId !== undefined) {
      try { window.turnstile.reset(widgetId); } catch { verificationUnavailable(); }
    }
  }

  function unlockFields() {
    lockedFields.forEach(field => { field.disabled = false; });
    lockedFields = [];
    button.disabled = false;
  }

  function showConfirmation() {
    saved = true;
    button.disabled = true;
    form.reset();
    preselectService();
    copyText.hidden = true;
    copyStatus.textContent = "";
    status.textContent = "Your enquiry has been received. I’ll reply by email.";
    submissionId = null;
    try { sessionStorage.removeItem(submissionKey); } catch {}

    let analyticsAllowed = false;
    try { analyticsAllowed = localStorage.getItem("swaymark-analytics-consent") === "allowed"; } catch {}
    try {
      sessionStorage.setItem(receiptKey, JSON.stringify({ savedAt: Date.now(), analyticsAllowed }));
    } catch {
      // Keep the confirmed result visible here if the browser cannot carry a receipt to /thanks.
      form.dispatchEvent(new Event("swaymark:enquiry-confirmed-in-place"));
      return;
    }
    location.assign("/thanks");
  }

  window.addEventListener("pagehide", () => {
    if (!pending) return;
    const controller = pending;
    pending = null;
    controller.abort();
    unlockFields();
    showFailure(retryMessage);
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    if (saved) {
      saved = false;
      status.textContent = "";
      button.disabled = false;
    }
    resetVerification();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending || saved) return;
    if (!token) {
      showFailure("Complete the security check, then select Send enquiry again. You can also email or call Janus below.");
      return;
    }

    const id = getSubmissionId();
    const body = {
      submissionId: id,
      name: fields.name.value, email: fields.email.value, business: fields.business.value,
      service: fields.service.value, timeframe: fields.timeframe.value, message: fields.message.value,
      honey: fields._honey.value, consent: fields.privacy_ack.checked, turnstileToken: token
    };
    token = ""; // Each verification is usable once, including when the response is unknown.
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 9000);
    button.disabled = true;
    status.textContent = "Sending your enquiry…";
    lockedFields = Array.from(fields).filter(field => field.name && !field.disabled);
    lockedFields.forEach(field => { field.disabled = true; });

    let confirmed = false;
    let failure = retryMessage;
    try {
      const response = await fetch(enquiryUrl, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        cache: "no-store", redirect: "error", signal: controller.signal
      });
      if (response.status === 200 || response.status === 201) {
        const result = await response.json();
        confirmed = result?.ok === true && result.synced === true && result.submissionId === id;
      } else if (response.status === 409) {
        failure = "This retry has different details from the original enquiry. Restore the original details and try again, or email or call Janus below.";
      }
    } catch {
      // Keep the fields and ID whether the request failed before or after HQ received it.
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = null;
        unlockFields();
        if (confirmed) showConfirmation();
        else {
          resetVerification();
          showFailure(failure);
        }
      }
    }
  });

  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async = true;
  script.addEventListener("error", verificationUnavailable);
  script.addEventListener("load", () => {
    try {
      widgetId = window.turnstile.render(widget, {
        sitekey: sync.siteKey,
        action: "swaymark_contact",
        size: window.matchMedia("(max-width: 480px)").matches ? "compact" : "normal",
        "response-field": false,
        callback: value => { token = value; },
        "expired-callback": resetVerification,
        "error-callback": verificationUnavailable,
        "timeout-callback": verificationUnavailable
      });
    } catch {
      verificationUnavailable();
    }
  });

  fallback.hidden = true;
  form.hidden = false;
  document.head.append(script);
})();
