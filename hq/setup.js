// Temporary owner onboarding for the business HQ preview.
(() => {
  "use strict";

  const origin = "https://codex-hq-business-preview.swaymark.pages.dev";
  const path = "/hq/setup";
  const userUrl = "https://wmawuzjusnwsulpmdxpc.supabase.co/auth/v1/user";
  const publicKey = "sb_publishable_CU1CqbT3gDwFz_x2kcp4oA_pkTRv9KT";
  const ownerEmail = "swaymark.studio@gmail.com";
  if (location.pathname !== path && location.pathname !== path + ".html") return;

  let accessToken = "";
  if (location.search || location.hash) {
    if (location.origin === origin) {
      const fragment = new URLSearchParams(location.hash.slice(1));
      if (fragment.get("type") === "invite" && fragment.getAll("access_token").length === 1) {
        accessToken = fragment.get("access_token");
      }
    }
    try {
      history.replaceState(null, "", path);
    } catch {
      location.replace(path);
      return;
    }
  }
  if (!accessToken) return;

  async function userRequest(method, password) {
    const headers = {apikey:publicKey, Authorization:"Bearer " + accessToken};
    if (method === "PUT") headers["Content-Type"] = "application/json";
    return fetch(userUrl, {
      method, headers,
      body:method === "PUT" ? JSON.stringify({password}) : undefined,
      cache:"no-store", credentials:"omit", redirect:"error", referrerPolicy:"no-referrer",
      signal:AbortSignal.timeout(15000)
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    const form = document.querySelector("#setup-form");
    const status = document.querySelector("#setup-status");
    const password = document.querySelector("#new-password");
    const confirmation = document.querySelector("#confirm-password");
    const button = form.querySelector("button");

    function clearInvite() {
      accessToken = "";
      form.reset();
      form.hidden = true;
    }

    addEventListener("pagehide", clearInvite, {once:true});
    status.textContent = "Verifying the business invitation…";
    try {
      const response = await userRequest("GET");
      if (!response.ok || (await response.json()).email !== ownerEmail) throw Error();
    } catch {
      clearInvite();
      status.textContent = "This invitation could not be verified. Open a fresh invitation for the SwayMark business account.";
      return;
    }
    if (!accessToken) return;

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled || !accessToken) return;
      if (password.value !== confirmation.value) {
        status.textContent = "The passwords must match.";
        confirmation.focus();
        return;
      }

      button.disabled = true;
      status.textContent = "Saving your HQ password…";
      try {
        const response = await userRequest("PUT", password.value);
        if (response.status === 401 || response.status === 403) {
          clearInvite();
          status.textContent = "This invitation has expired. Open a fresh invitation to set your password.";
        } else if (!response.ok) {
          status.textContent = "Supabase could not save that password. Choose a stronger password and try again.";
        } else {
          clearInvite();
          status.textContent = "Your HQ password is set. You can now sign in with the SwayMark business account.";
        }
      } catch {
        status.textContent = "The password update could not be confirmed. Check your connection and try again.";
      } finally {
        button.disabled = false;
      }
    });

    status.textContent = "Invitation verified. Choose a password for the SwayMark business account.";
    form.hidden = false;
    password.focus();
  }, {once:true});
})();
