# SWAYMARK | Website Development, SEO and Digital Marketing

Static business website for SWAYMARK.

## Website
- Primary public URL: https://swaymark.pages.dev/
- Legacy site (remains online, now advertises Pages as canonical): https://janusoosthuizen2-work.github.io/swaymark-website/
- Primary free hosting: Cloudflare Pages, built from GitHub main branch, repository root
- Legacy hosting: GitHub Pages remains active for existing visitors
- Business enquiries: swaymark.studio@gmail.com and 070 434 7735 (both public)
- Contact form: native HTTPS POST to FormSubmit.co (free external service), with default reCAPTCHA and a hidden spam honeypot. Submission is emailed to swaymark.studio@gmail.com after new-recipient email activation (requires verification after changing the destination mailbox). No custom server/API credentials are stored in client code. FormSubmit archives submissions for 30 days according to its documentation.
- Form handling: branded `thanks.html` after a completed submission and any spam challenge. An earlier form test went to the former personal mailbox. Verify the new SWAYMARK Gmail destination with FormSubmit and send a fresh test before relying on email delivery.
- The contact page loads Cloudflare Turnstile when HQ enquiry syncing is enabled. Verified submissions attempt an HQ copy before the native FormSubmit handoff. If the widget is unavailable or the HQ request times out, the email form still works independently. Visitors can also copy their project details and email or call directly. See the [delivery verification guide](hq/ENQUIRY_SYNC_SETUP.md#website-enquiry-status).
- SEO: unique metadata, canonical URLs, JSON-LD, sitemap.xml, index/follow. The primary URL has a verified Search Console property and a submitted sitemap.

## Included pages
The marketing sitemap includes Home, Services, Web Design, SEO, Selected Work, About, Contact, Privacy and Terms. The enquiry confirmation and 404 pages stay outside the sitemap. Selected Work starts with the live SWAYMARK site and labels the illustrative design concepts separately.

## Work safely
- Keep any client examples labelled honestly. Ask permission before displaying client work, logos, proprietary data or quantified results.
- SWAYMARK is not yet confirmed as a legally available mark. Check the relevant company-registration and trademark records wherever you intend to operate before registering or investing in the brand.
- The public Privacy and Terms pages describe the current operator and enquiry process. They are not a substitute for professional legal review before paid engagements.
- No provider can guarantee 100/100 Lighthouse in every environment, or a particular Google ranking/indexing date.

## Preview/test
The [service guide](sales/swaymark-services.pdf) is ready to share with prospects. The [enquiry and quote templates](sales/enquiry-and-quote-templates.md) cover the first reply, discovery, written scope and follow-up.

The contact browser checks run from `tools/contact-flow` with `npm ci`, `npx playwright-core install --only-shell chromium` and `npm test`. They use local copies of the pages and simulate the external providers. To use an existing Chromium browser, set `CHROMIUM_PATH` to its executable.

Run `python tools/seo_preview_check.py <cloudflare-preview-origin> --require-preview-noindex` to check HTTP status codes, redirect hops, metadata, sitemap, private routes and the enquiry destination on a Pages preview. The crawler uses GET only.

From this directory run `python -m http.server 8000` then browse http://127.0.0.1:8000.
For new domain hosting, update canonical references with `python tools/prepare_launch.py --url https://your-actual-domain.example/` after the new domain is working.

## Business and legal status
- SWAYMARK is currently a trading name operated by Janus Oosthuizen as an individual in South Africa, not a registered company. Do not claim (Pty) Ltd or invent company/VAT numbers.
- Site only accepts enquiries, not paid online orders or binding contracts. Agree client scope and commercial terms in a separate signed or accepted written agreement.
- Before paid client projects or incorporation, confirm appropriate business contact details, regulatory obligations, name clearance and a separate written service agreement.

## SEO submission
In Google Search Console, open the verified URL-prefix property `https://swaymark.pages.dev/` to check processing for the submitted `sitemap.xml`. The sitemap lists the clean Cloudflare Pages URLs. The Pages root robots.txt advertises the sitemap. Keep the homepage verification tags in place for the owner accounts. Monitor indexing and canonical selection as Google recrawls links from the legacy GitHub Pages site.

## Google Analytics and Tag Manager

1. In [Google Analytics](https://analytics.google.com/) use the SWAYMARK GA4 property and web stream for `https://swaymark.pages.dev/`. Turn off Enhanced Measurement and Google signals. Leave user-provided data collection and Google Ads linking disabled. Set the GA4 event data retention to the intended reporting period.
2. In the SWAYMARK [Google Tag Manager](https://tagmanager.google.com/) web container, create Data Layer Variables for `sw_page_location` and `sw_page_referrer`. Add a Google tag for the GA4 Measurement ID, triggered on **Initialization – All Pages**. In Configuration settings, set `send_page_view`, `allow_google_signals`, and `allow_ad_personalization_signals` to `false`. Set `cookie_domain` to `none` and `page_location` / `page_referrer` to their corresponding Data Layer Variables.
3. Create one **Google Analytics: GA4 Event** tag for the same Measurement ID. Set Event Name to the built-in `{{Event}}` variable. Use a **Custom Event** trigger with regex `^(page_view|generate_lead|email_click|phone_click)$`. Set `page_location` and `page_referrer` on the event tag as well, using the same variables. Preview, confirm only these tags are present, and publish the container.
4. Set `analytics.containerId` (`GTM-…`) and `analytics.measurementId` (`G-…`) in `assets/config.js` and deploy. The container loads only on the configured public origin after analytics consent. When changing domains, update `analytics.origin` along with the canonical URLs. Use your browser’s Network tab to check that before consent and after declining there are no requests to Google Tag Manager or Analytics. Use Tag Assistant and GA4 Realtime to check that allowing analytics records one page view. Check that browsing the private HQ and preview domains produces no hits.
5. Mark `generate_lead` as a GA4 key event. Run a labelled test enquiry through the FormSubmit spam check after opting in, and confirm one event on the provider’s return to `/thanks`. The provider return must complete in the same tab within two hours. Refreshing or opening `/thanks` directly should not create another lead. `generate_lead` records return from the form provider. Verify mailbox delivery separately. `email_click` and `phone_click` measure clicks to open those channels. Analytics receives approved campaign tags only. Form values, link targets and other URL parameters are excluded.
6. In GA4 Admin → Product links → Search Console links, link the verified URL-prefix property to this web stream. Use an Analytics account with Editor access and verified Search Console ownership.

### Campaign links

Use these links in external promotions. Each campaign link needs one `utm_source`, one `utm_medium`, and one `utm_campaign`, spelled as shown. Use GA4 Traffic acquisition with the **Session source / medium** or **Session campaign** dimension to compare visits and `generate_lead` by channel. Visitors who allow analytics can be attributed to these links.

| Channel | `utm_source` | `utm_medium` | Copy-ready link |
| --- | --- | --- | --- |
| LinkedIn organic | `linkedin` | `social` | `https://swaymark.pages.dev/contact?service=website&utm_source=linkedin&utm_medium=social&utm_campaign=website_launch#project-enquiry` |
| Instagram organic | `instagram` | `social` | `https://swaymark.pages.dev/contact?service=seo&utm_source=instagram&utm_medium=social&utm_campaign=seo_improvements#project-enquiry` |
| Facebook organic | `facebook` | `social` | `https://swaymark.pages.dev/contact?service=care&utm_source=facebook&utm_medium=social&utm_campaign=website_care#project-enquiry` |
| Email outreach | `outreach` | `email` | `https://swaymark.pages.dev/contact?service=website&utm_source=outreach&utm_medium=email&utm_campaign=website_launch#project-enquiry` |
| WhatsApp | `whatsapp` | `referral` | `https://swaymark.pages.dev/contact?service=seo&utm_source=whatsapp&utm_medium=referral&utm_campaign=seo_improvements#project-enquiry` |
| Partner referrals | `partner` | `referral` | `https://swaymark.pages.dev/contact?service=care&utm_source=partner&utm_medium=referral&utm_campaign=website_care#project-enquiry` |

Every listed source and medium pair can use any of the three campaign names. Keep these labels for public campaigns and use the `service` value to preselect the relevant enquiry option. Analytics strips fragments and other parameters, including advertising click IDs. Incomplete, repeated, or unapproved campaign tags are omitted from the analytics URL.

## SWAYMARK Business Hub
For the `/hq/` workspace, follow the [HQ database setup and enquiry guide](hq/ENQUIRY_SYNC_SETUP.md#set-up-the-hq-database). A fresh HQ database uses the base schema followed by the HQ migrations.

The working device-only prototype is at https://swaymark.pages.dev/hub/. The new independent cloud app is at https://swaymark.pages.dev/app/ and requires a separate SWAYMARK-owned Supabase project before real use. See app/README.md for setup and security requirements. No Clean Carpets & Pest Control Perth database is connected to the SWAYMARK app.
