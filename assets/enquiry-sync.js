// Run the labelled HQ enquiry only on the dedicated preview.
(async () => {
  "use strict";

  const previewOrigin = "https://codex-swaymark-hq-private-test.swaymark.pages.dev";
  if (location.origin !== previewOrigin) return;

  const testKey = "swaymark-enquiry-test";
  const receiptKey = "swaymark-enquiry-receipt";
  const preferenceKey = "swaymark-analytics-consent";
  const confirmation = document.querySelector("[data-enquiry-receipt]");
  if (confirmation) {
    let receipt;
    try {
      if (sessionStorage.getItem(testKey) !== "active") return;
      const stored = sessionStorage.getItem(receiptKey);
      sessionStorage.removeItem(receiptKey);
      const candidate = JSON.parse(stored);
      const age = Date.now() - candidate?.savedAt;
      if (age >= 0 && age <= 120000) {
        sessionStorage.setItem(testKey, "completed");
        receipt = candidate;
      }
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
  if (!form || sync?.enabled !== true || !/^[a-zA-Z0-9_-]{12,150}$/.test(sync.siteKey ?? "")) return;

  const gate = document.querySelector("[data-enquiry-test-gate]");
  const gateStatus = gate.querySelector("[data-enquiry-test-status]");
  const gateButton = gate.querySelector("[data-enquiry-test-unlock]");
  const idInput = gate.querySelector("#enquiry-test-id");
  const passcodeInput = gate.querySelector("#enquiry-test-passcode");
  gate.hidden = false;

  const submissionId = await new Promise(resolve => {
    gateButton.addEventListener("click", () => {
      const id = idInput.value.trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
        gateStatus.textContent = "Enter the assigned test submission ID.";
        idInput.focus();
        return;
      }
      if (!/^[0-9a-f]{64}$/.test(passcodeInput.value)) {
        gateStatus.textContent = "Enter the assigned test passcode.";
        passcodeInput.focus();
        return;
      }
      try {
        if (sessionStorage.getItem(testKey) === "completed") {
          gateStatus.textContent = "This tab has already recorded the test enquiry.";
          passcodeInput.value = "";
          return;
        }
        sessionStorage.removeItem(receiptKey);
        sessionStorage.setItem(testKey, "active");
      } catch {
        gateStatus.textContent = "This preview needs session storage to verify the enquiry receipt.";
        return;
      }
      gateButton.disabled = true;
      resolve(id);
    });
  });
  let qaPasscode = passcodeInput.value;
  passcodeInput.value = "";
  idInput.value = "";
  gate.hidden = true;

  const fields = form.elements;
  const testLabel = "SWAYMARK E2E TEST - DO NOT ACTION";
  fields.name.value = testLabel;
  fields.business.value = testLabel;
  fields.email.value = "swaymark.studio@gmail.com";
  fields.service.value = "Performance & analytics";
  fields.timeframe.value = "";
  fields.message.value = testLabel + ". Synthetic verification of the HQ receipt and enquiry notification. No client work is requested.";
  [fields.name, fields.business, fields.email, fields.message].forEach(field => { field.readOnly = true; });
  fields.service.disabled = true;
  fields.timeframe.disabled = true;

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

  const enquiryUrl = "https://glopetsbjaoxutjghgdo.supabase.co/functions/v1/swaymark-enquiry-preview";
  const retryMessage = "The test receipt could not be confirmed. Complete the security check and retry with this same submission ID.";
  let token = "";
  let widgetId;
  let pending = null;
  let saved = false;
  let lockedFields = [];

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

  function analyticsAllowed() {
    try { return localStorage.getItem(preferenceKey) === "allowed"; } catch { return false; }
  }

  function showConfirmation(newSubmission) {
    saved = true;
    qaPasscode = "";
    button.disabled = true;
    form.reset();
    copyText.hidden = true;
    copyStatus.textContent = "";
    status.textContent = "HQ confirmed receipt of the labelled test.";
    try {
      sessionStorage.setItem(receiptKey, JSON.stringify({
        savedAt: Date.now(),
        analyticsAllowed: newSubmission && analyticsAllowed()
      }));
    } catch {
      status.textContent = "HQ confirmed receipt. The test receipt could not be passed to the GA4 confirmation page.";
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
    if (event.persisted && !saved) resetVerification();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending || saved) return;
    if (!analyticsAllowed()) {
      status.textContent = "Choose Allow analytics in Analytics settings before sending the labelled test.";
      return;
    }
    if (!token) {
      showFailure("Complete the security check, then select Send enquiry again.");
      return;
    }

    const body = {
      submissionId,
      name: fields.name.value, email: fields.email.value, business: fields.business.value,
      service: fields.service.value, timeframe: fields.timeframe.value, message: fields.message.value,
      honey: fields._honey.value, consent: fields.privacy_ack.checked, turnstileToken: token,
      qaPasscode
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
    let newSubmission = false;
    let failure = retryMessage;
    try {
      const response = await fetch(enquiryUrl, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: controller.signal
      });
      if (response.status === 200 || response.status === 201) {
        const result = await response.json();
        confirmed = result?.ok === true && result.synced === true && result.submissionId === submissionId;
        newSubmission = response.status === 201;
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
        if (confirmed) showConfirmation(newSubmission);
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
