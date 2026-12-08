const mailbox = "swaymark.studio@gmail.com";
const submissionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestOptions(body, contentType, accessToken) {
  const headers = { "Content-Type": contentType };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return { method: "POST", headers, body, signal: AbortSignal.timeout(8000) };
}

export async function notifyBusinessInbox(submissionId) {
  if (!submissionIdPattern.test(submissionId)) throw new Error("Invalid enquiry reference");

  const clientId = Deno.env.get("SWAYMARK_GMAIL_CLIENT_ID");
  const clientSecret = Deno.env.get("SWAYMARK_GMAIL_CLIENT_SECRET");
  const refreshToken = Deno.env.get("SWAYMARK_GMAIL_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) throw new Error("Business Gmail credentials are missing");

  let accessToken;
  try {
    const credentials = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    });
    const response = await fetch("https://oauth2.googleapis.com/token", requestOptions(credentials, "application/x-www-form-urlencoded"));
    if (response.ok) accessToken = (await response.json()).access_token;
  } catch {
    throw new Error("Business Gmail authorization service is unavailable");
  }
  if (typeof accessToken !== "string" || !accessToken) throw new Error("Business Gmail authorization failed");

  const message = [
    `From: SWAYMARK HQ <${mailbox}>`,
    `To: ${mailbox}`,
    `Subject: SWAYMARK E2E TEST - DO NOT ACTION [${submissionId}]`,
    `Message-ID: <enquiry-${submissionId}@swaymark.pages.dev>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "A website enquiry has been saved to SWAYMARK HQ.",
    `Reference: ${submissionId}`,
    "Open Enquiries in HQ: https://swaymark.pages.dev/hq/#enquiries",
    ""
  ].join("\r\n");
  const raw = btoa(message).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const url = `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(mailbox)}/messages/send`;
  let response;
  try {
    response = await fetch(url, requestOptions(JSON.stringify({ raw }), "application/json", accessToken));
  } catch {
    throw new Error("Business Gmail delivery outcome is unknown");
  }
  if (!response.ok) throw new Error(`Business Gmail rejected the notification (${response.status})`);

  const result = await response.json().catch(() => null);
  if (typeof result?.id !== "string" || !result.id) throw new Error("Business Gmail delivery outcome is unknown");
  return result.id;
}
