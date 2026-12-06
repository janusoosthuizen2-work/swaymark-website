/** Public SWAYMARK website settings. Do not store credentials in this file. */
window.SWAYMARK_CONFIG = {
  businessEmail: 'swaymark.studio@gmail.com',
  businessPhone: '070 434 7735',
  // Public Google Tag Manager and GA4 IDs. Both are required to enable analytics.
  analytics: { origin: 'https://swaymark.pages.dev', containerId: 'GTM-WMKGMTNJ', measurementId: 'G-RR8LHHYKS9' },
  // Public Turnstile site key; private verification secret stays in Supabase.
  hqSync: { enabled: true, siteKey: '0x4AAAAAAGFP9e-QYtTniXjk' }
};
