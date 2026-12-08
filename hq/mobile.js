/* Device permission and subscriptions belong to this installation of HQ. */
window.HQMobile = (() => {
  if (typeof HQ_ENABLED === "undefined" || !HQ_ENABLED) return;
  const worker = navigator.serviceWorker;
  const ready = worker ? worker.register("/hq/sw.js", {scope:"/hq/"}).then(() => worker.ready).catch(() => null) : Promise.resolve(null);
  let installPrompt, key, registration, subscription, enabled = false, busy = false;
  let status = "Checking this device…", action = "", sequence = 0;

  async function device(action, endpoint) {
    if (!S.session) throw Error("Please sign in to HQ.");
    if (Date.now() > S.session.expires - 60000) await renewSession();
    const response = await fetch(API + "/functions/v1/swaymark-public-enquiry/devices", {
      method:"POST", headers:{apikey:KEY, Authorization:"Bearer " + S.session.access, "Content-Type":"application/json"},
      body:JSON.stringify({action, endpoint}), signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw Error("Could not reach HQ. Check your connection and try again.");
    return response.json();
  }
  function panel() {
    return '<section class="panel device-panel"><h2>Phone and notifications</h2><p>Sign in with the same HQ account on each device to see your shared enquiries and clients.</p><details><summary>Install HQ on your phone</summary><p><strong>iPhone</strong> · Open HQ in Safari, tap Share, then Add to Home Screen. If shown, turn on Open as Web App. Open HQ from its new icon. Alerts require iOS 16.4 or later.</p><p><strong>Android</strong> · Open HQ in Chrome, open the menu, then tap Add to Home screen and Install.</p></details><button class="btn secondary" id="hq-install" hidden>Install HQ</button><h3>New website enquiries</h3><p id="hq-device-status" role="status"></p><div class="device-actions"><button class="btn primary" id="hq-alert-toggle" hidden></button><button class="btn secondary" id="hq-alert-test" hidden>Send test alert</button></div></section>';
  }
  function paint() {
    const label = document.getElementById("hq-device-status");
    if (!label) return;
    label.textContent = status;
    const toggle = document.getElementById("hq-alert-toggle");
    toggle.hidden = !action;
    toggle.disabled = busy;
    toggle.textContent = action === "off" ? "Turn off alerts" : action === "retry" ? "Try again" : "Turn on alerts";
    const test = document.getElementById("hq-alert-test");
    test.hidden = !enabled;
    test.disabled = busy;
    document.getElementById("hq-install").hidden = !installPrompt;
  }
  async function inspect() {
    paint();
    if (busy) return;
    const attempt = ++sequence;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const standalone = navigator.standalone || window.matchMedia("(display-mode: standalone)").matches;
    enabled = false;
    action = "";
    if (ios && !standalone) status = "Add HQ to your Home Screen, then open the icon to turn on alerts.";
    else if (!worker || !("Notification" in window) || !("PushManager" in window)) status = "This browser does not support device alerts. Try an installed copy of HQ on a supported phone.";
    else if (Notification.permission === "denied") status = "Alerts are blocked. Allow notifications for HQ in your device or browser settings.";
    else {
      status = "Checking this device…";
      paint();
      try {
        const reg = await ready;
        if (!reg?.pushManager) throw Error();
        const sub = await reg.pushManager.getSubscription();
        const publicKey = keyBytes((await device("key")).publicKey);
        const matches = usesCurrentKey(sub, publicKey);
        const result = matches ? await device("status", sub.endpoint) : null;
        if (attempt !== sequence) return;
        registration = reg; subscription = sub; key = publicKey;
        enabled = !!result?.enabled;
        action = enabled ? "off" : "on";
        if (enabled) status = "Enquiry alerts are on for this device.";
        else if (sub && !matches) status = "Turn on alerts again to connect this device to the workspace.";
        else status = "Get a private alert on this device when a new website enquiry reaches HQ.";
      } catch {
        if (attempt !== sequence) return;
        status = "HQ could not check alerts. Check your connection and try again.";
        action = "retry";
      }
    }
    paint();
  }
  function keyBytes(value) {
    return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  }
  function usesCurrentKey(sub, publicKey) {
    const savedKey = sub?.options?.applicationServerKey;
    if (!savedKey || savedKey.byteLength !== publicKey.length) return false;
    return new Uint8Array(savedKey).every((byte, index) => byte === publicKey[index]);
  }
  async function disable(sub) {
    if (!sub) return;
    // Stopping at the browser also invalidates delivery if HQ is temporarily offline.
    if (await sub.unsubscribe()) {
      await device("unsubscribe", sub.endpoint).catch(() => {});
    } else {
      await device("unsubscribe", sub.endpoint);
    }
  }
  async function click(event) {
    const id = event.target.closest("button")?.id;
    if (id === "hq-install" && installPrompt) {
      const prompt = installPrompt; installPrompt = null; await prompt.prompt(); paint(); return;
    }
    if (busy || !["hq-alert-toggle","hq-alert-test"].includes(id)) return;
    if (action === "retry" && id === "hq-alert-toggle") { await inspect(); return; }
    busy = true; ++sequence; paint();
    try {
      if (id === "hq-alert-test") {
        await device("test", subscription.endpoint);
        status = "Test sent. Look for a Swaymark HQ alert on this device.";
      } else if (action === "on") {
        // Safari requires this call to run directly in the tap handler.
        const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
        if (permission !== "granted") {
          status = permission === "denied" ? "Alerts are blocked. Allow notifications for HQ in your device settings." : "Permission was dismissed. Tap Turn on alerts to try again.";
          if (permission === "denied") action = "";
        } else {
          subscription = await registration.pushManager.getSubscription();
          if (subscription && !usesCurrentKey(subscription, key)) {
            await disable(subscription);
            subscription = null;
          }
          subscription ||= await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key});
          await device("subscribe", subscription.endpoint);
          enabled = true; action = "off"; status = "Enquiry alerts are on for this device.";
        }
      } else if (action === "off") {
        await disable(subscription);
        subscription = null; enabled = false; action = "retry"; status = "Enquiry alerts are off for this device.";
      }
    } catch {
      status = "Could not complete that request. Check notification permissions and your connection, then try again.";
      action = "retry";
    } finally { busy = false; paint(); }
    if (!enabled && !subscription && action === "retry") await inspect();
  }
  async function signOut() {
    ++sequence;
    if (!worker) return;
    try {
      const reg = await worker.getRegistration("/hq/");
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) await disable(sub);
    } finally { subscription = null; enabled = false; key = null; }
  }
  window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); installPrompt = event; paint(); });
  window.addEventListener("appinstalled", () => { installPrompt = null; paint(); });
  worker?.addEventListener("message", event => {
    if (event.data?.type === "open-enquiries" && !document.querySelector("#edit-dialog")) {
      go("enquiries");
      if (S.session) fetchItems();
    }
  });
  document.addEventListener("click", click);
  return {panel, inspect, signOut};
})();
