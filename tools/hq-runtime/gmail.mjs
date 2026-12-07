import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../supabase/functions/swaymark-public-enquiry/gmail.js", import.meta.url), "utf8");
const mailbox = "swaymark.studio@gmail.com";
const reference = "28bcd713-8723-4c73-85a7-e5756007c2b3";
const credentials = {
  SWAYMARK_GMAIL_CLIENT_ID: "mock-client",
  SWAYMARK_GMAIL_CLIENT_SECRET: "mock-secret",
  SWAYMARK_GMAIL_REFRESH_TOKEN: "mock-refresh"
};

function fixture(fetch, secrets = credentials) {
  return vm.runInNewContext(source.replace("export async function", "async function") + "\nnotifyBusinessInbox;", {
    AbortSignal, URLSearchParams, btoa, fetch, Deno: { env: { get: key => secrets[key] } }
  });
}

test("Gmail notification sends only the reference and a private HQ link to the business inbox", async () => {
  const requests = [];
  const notify = fixture(async (url, options) => {
    requests.push({ url, options });
    return Response.json(requests.length === 1 ? { access_token: "mock-token" } : { id: "mock-message" });
  });
  assert.equal(await notify(reference), "mock-message");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://oauth2.googleapis.com/token");
  assert.equal(requests[0].options.body.get("grant_type"), "refresh_token");
  assert.equal(requests[1].url, `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(mailbox)}/messages/send`);
  assert.equal(requests[1].options.headers.Authorization, "Bearer mock-token");
  const { raw } = JSON.parse(requests[1].options.body);
  const [header, body] = Buffer.from(raw, "base64url").toString().split("\r\n\r\n");
  assert.ok(header.includes(`From: SWAYMARK HQ <${mailbox}>\r\nTo: ${mailbox}\r\n`));
  assert.ok(header.includes(`Subject: New SWAYMARK website enquiry [${reference}]\r\n`));
  assert.equal(body, `A website enquiry has been saved to SWAYMARK HQ.\r\nReference: ${reference}\r\nOpen Enquiries in HQ: https://swaymark.pages.dev/hq/#enquiries\r\n`);
});

test("Gmail notification rejects invalid references and missing credentials before any network request", async () => {
  const notify = fixture(() => assert.fail("unexpected network request"), {});
  await assert.rejects(notify("invalid"), /Invalid enquiry reference/);
  await assert.rejects(notify(reference), /Business Gmail credentials are missing/);
});

test("Gmail notification surfaces an unknown outcome without sending again or exposing details", async () => {
  let sends = 0;
  const notify = fixture(async url => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "mock-token" });
    sends++;
    throw new Error("mock-secret and provider-specific details");
  });
  await assert.rejects(notify(reference), { message: "Business Gmail delivery outcome is unknown" });
  assert.equal(sends, 1);
});
