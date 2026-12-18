# SYNTHNET website

Dependency-free Vercel website for SYNTHNET Desktop. The UI is plain HTML, CSS and browser JavaScript. The API routes use only Node built-ins and the platform `fetch` available in Node 18+.

## Local development

```sh
cd website
npm test
npm run build
npm run dev:mock
```

Open `http://127.0.0.1:4173`. The mock server supplies a fictional local response only for development; it is not product or release data.

## Vercel configuration

Set `GITHUB_OWNER` and `GITHUB_REPO` in the Vercel project environment. `GITHUB_TOKEN` is optional and is read only by server-side API code; it is never sent to the browser. `GITHUB_API_BASE` is available for tests and controlled proxy environments. The API caches successful data in-process and serves a stale cached response if GitHub is temporarily unavailable.

The ISP Network page is protected by the build-time Vercel variable `ISP_ENABLED`. It is disabled by default: unset it or set `ISP_ENABLED=false` and `/isp` publishes only the maintenance/coming-soon page, with the ISP interaction script removed. Set `ISP_ENABLED=true` only in a Vercel Preview or a deliberately enabled production deployment, then redeploy; changing the variable does not alter an already-built static deployment. The flag controls only the public ISP surface and does not affect Desktop payment or SMS integrations.

The maintenance page includes an ISP early-access waitlist backed by Resend. Add `RESEND_API_KEY` as a Vercel Secret, `RESEND_FROM_EMAIL` as a verified sender such as `updates@anonymiketech.space` (a display name is also accepted, for example `SYNTHNET <updates@anonymiketech.space>`), and optionally `RESEND_SEGMENT_ID` with the Resend Segment ID for `ISP Network Early Access`. The API key stays inside the Vercel Function and is never sent to the browser. The endpoint creates a Resend Contact, assigns it to the Segment when configured, and sends an immediate confirmation email. Later, send a Resend Broadcast to that Segment when ISP account registration is ready. Resend stores the waitlist; it is not a substitute for the future ISP account, tenant, billing, session, or permission database.

The `/account` operator area uses Supabase Auth email sign-in through same-origin Vercel Functions. Configure `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `SITE_URL=https://synthnetdesktop.anonymiketech.space` as Vercel environment variables; the service-role key must be a server-only Secret and must never be prefixed as a public/browser variable. In Supabase Auth URL Configuration, set the production Site URL and allow the exact HTTPS redirect `https://synthnetdesktop.anonymiketech.space/account` (add only the Preview URLs actually used). The site CSP remains same-origin. The owner reports applying the earlier account/device-link, billing, and payout-onboarding migrations. This workspace has not independently checked Supabase. The local code is not live until Vercel variables are configured and the website is separately deployed.

### Sign-in email templates

The `/account` page shows an owner-only **Sign-in email templates** section to addresses in `OPERATOR_ADMIN_EMAILS`. It includes editable, styled HTML templates for every Supabase Auth email (magic link, signup, invite, email change, password reset, reauthentication, password changed), a live preview with sample variable values, and copy buttons for the subject and HTML. The templates are pasted into the Supabase dashboard under Authentication → Email Templates; edits are saved only in the owner's browser (`localStorage`), and the server stores nothing. The templates include a hosted logo image at `https://synthnetdesktop.anonymiketech.space/assets/email-logo.png`, gradient color bands, a pulsing button, and subtle CSS animation where the mail client supports it (Apple Mail, iOS Mail); other clients show the same design without motion. Keep the Supabase Site URL set to `https://synthnetdesktop.anonymiketech.space` and add `https://synthnetdesktop.anonymiketech.space/account` to Redirect URLs. If Site URL is `localhost`, every sign-in link opens localhost. The link helper also falls back to the production origin if `SITE_URL` is set to localhost or a non-HTTPS address.

To improve delivery and replace Supabase's built-in sender, configure custom SMTP in Supabase Auth (for example Resend: host `smtp.resend.com`, port `465`, user `resend`, password = Resend API key, verified sender address). That keeps the current sign-in code unchanged.

### Operator payout-account onboarding

The payout form is shown only while Courtney access is active. The submission endpoint requires an explicit data-use acknowledgment, encrypts the submitted destination with AES-256-GCM before database storage, and calls the request-creation RPC with the operator's verified Supabase JWT. The database function binds the submitted user ID to `auth.uid()`. Direct table writes are revoked; the service role can read records and call the owner-review RPC. The admin email allowlist is enforced in the Vercel function, not independently by PostgreSQL, so `SUPABASE_SERVICE_ROLE_KEY` is a trusted backend secret and must remain private.

Before enabling this flow in any Vercel environment:

1. The owner reports applying `supabase/migrations/20261212170000_operator_payout_account_onboarding.sql` to Supabase. Confirm in the intended project that the migration completed successfully; do not apply it a second time if it is already recorded as applied. This workspace has not independently checked Supabase.
2. Generate a 32-byte encryption key locally with `openssl rand -base64 32`. Add its output as the server-only Vercel Secret `OPERATOR_PAYOUT_DATA_KEY`. Do not put the value in source control, a browser variable, this README, or chat. Keep a secure backup and keep the key stable while requests are pending; changing it makes pending ciphertext undecryptable unless those records are re-encrypted first.
3. Set `OPERATOR_ADMIN_EMAILS` to a comma-separated list of exact Supabase owner/admin sign-in email addresses. This setting is server-side. Only listed users can open the review queue or approve/reject requests.
4. Set both variables in the correct Vercel environment and redeploy only after the owner separately approves deployment. No variables, migration, or deployment have been changed by this task.

An authorized SYNTHNET administrator manually enters the submitted details in Courtney Tech. This setup does not call Courtney's API and sends no email notification; operators see request status on `/account`. Approval stores the `payment_account_id` only in the server-side mapping. The operator API returns a masked label, never that ID. Full submitted details are cleared from the active request after approval or rejection. The assigned provider ID and mapping history remain while needed for managed service, and account deletion cascades the records in this migration. Review the privacy notice and retention approach before collecting live details. No managed hotspot payments are activated by this flow.

The public site fetches `/api/latest` and `/api/releases`. Release notes are escaped before a small markdown subset is rendered, and download links are selected from published release assets. If release metadata is unavailable, the UI keeps the page usable and shows an explicit fallback state.

## Structure

- `src/`: static source, including `/account` operator sign-in and desktop approval
- `api/`: Vercel functions for GitHub release metadata and download redirects
- `build.js`: copies source and public assets into the deployable `public/` directory
- `dev-server.js`: Node-only local server; pass `--mock` for fake release data
- `test/`: Node test runner tests, including a fake GitHub server
- `vercel.json`: build, function, security-header and route configuration

No external runtime or build dependencies are required.
