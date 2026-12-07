# SWAYMARK HQ — automatic website enquiry syncing

## Set up the HQ database

1. For a fresh, SWAYMARK-owned Supabase project, run [the base schema](../app/database.sql). It creates the records table, owner policies, grants and indexes. For an existing installation of that schema, start at step 2.
2. Apply the SQL files in [HQ migrations](migrations/) in filename order, starting with [001_record_kinds.sql](migrations/001_record_kinds.sql). It expands the table's existing `kind` check to the 14 types used by HQ. The standalone `/app/` uses the base schema on its own.
3. Verify the resulting definition with this read-only query. The result should include `enquiries`, `clients`, `quotes`, `bookings`, `projects`, `tasks`, `finance`, `websites`, `seo`, `maintenance`, `domains`, `content`, `campaigns` and `settings`.

   ```sql
   select pg_get_constraintdef(oid)
   from pg_constraint
   where conrelid = 'public.swaymark_items'::regclass
     and conname = 'swaymark_items_kind_check';
   ```

The production table already supported all 14 types when checked on 2 December 2026. It needs no migration for this change. CI tests the setup in a disposable database.

For a separate HQ deployment, point the HQ client in `hq/app.js` and its connection policy in `_headers` at the new project, using only its publishable key in the browser. Follow the [base app guide](../app/README.md) for owner access and Data API settings. Before enabling website enquiry syncing on that deployment, configure its browser endpoint, Edge Function target project, owner and allowed website origin.

## Website enquiry delivery

The contact page on swaymark.pages.dev uses Cloudflare Turnstile. After server-side verification, the Supabase Edge Function saves the enquiry to the private HQ workspace and returns a receipt. Response or connection loss can be retried with the same enquiry reference and a fresh security check. A matching retry returns the original receipt without saving another record or sending another notification.

A new enquiry schedules a Gmail alert and any enabled HQ device alerts after the save. The Gmail alert goes to swaymark.studio@gmail.com and includes the enquiry reference and an HQ link. Customer contact details and the message stay in HQ. An email delivery problem leaves the enquiry saved. Check the function logs and the business inbox by reference before manually following up after an uncertain email result.

## Configure the business Gmail sender

1. Enable the Gmail API in the Google Cloud project owned by swaymark.studio@gmail.com. Use the Gmail send-only permission (`https://www.googleapis.com/auth/gmail.send`) and authorize offline access under that mailbox.
2. Store the OAuth client ID, client secret and refresh token as `SWAYMARK_GMAIL_CLIENT_ID`, `SWAYMARK_GMAIL_CLIENT_SECRET` and `SWAYMARK_GMAIL_REFRESH_TOKEN` in the existing HQ Edge Function environment. Keep credentials out of Git and chat.
3. Verify that the same production project and the existing `SWAYMARK_TURNSTILE_SECRET` are configured. Preserve the HQ owner's Supabase user ID when changing their sign-in email so the account keeps its existing enquiries, settings and access policies.

## Verify before publishing

- Use a private preview session to exercise the staged contact page and assets. The real Turnstile and analytics configurations are bound to the current website origin, so use the staged assets only in the test browser at that origin for the real integration check.
- Send one labelled test with analytics consent. Match the one New website enquiry in HQ to the one reference in the notification received by the business inbox. Check the matching test device for one `generate_lead` in GA4, then refresh the thank-you page and check that the count stays at one.
- Publish the public form only after all three results are verified. The Edge Function supports older browser code during rollout. Existing requests without a submission reference keep the legacy mirror response and device-alert behavior.
- Visitors can email or call directly when the form or security check is unavailable. The Pages `/api/enquiry` function is an unused alternative. The active intake is `swaymark-public-enquiry`.

## Sources
- Supabase Edge Function: `supabase/functions/swaymark-public-enquiry/index.ts`
- Public form: `contact.html`; client mirroring: `assets/enquiry-sync.js`
- Public configuration: `assets/config.js`
- HQ: `hq/app.js`
- Supabase: `glopetsbjaoxutjghgdo`
