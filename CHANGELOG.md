# Changelog

All notable changes to SYNTHNET Desktop are documented here.

## [Unreleased]

<!-- Add plain-language notes under Unreleased. -->

## [0.0.7] - 2026-12-24


### Added

**Dashboard controls and Operator account card.** File, View, Account and Help now live inside the dashboard under **Desktop controls**, so operators do not need to hunt for the top-left menu bar. The **Operator account** card shows the desktop link status and gives clear actions: link this desktop, cancel a pending link, refresh managed access status, open the operator account page, and unlink this desktop. On Windows, the old menu bar is still available: press **Alt** to show it. In a normal browser, desktop-only buttons stay off and a clear note explains that they work in the desktop app. These controls use a small, fixed bridge in the desktop app, so they start working only after the operator installs v0.0.7. The dashboard layout and tour text can still arrive through automatic UI updates.

**Operator account on the website (`/account`).** Operators now have one clear account page for desktop services: sign in with a one-time email link (no password), approve a desktop with the 12-character pairing code from the app, review or revoke connected desktops, check Courtney Tech access (KSh 400 per month or KSh 3,000 per year where offered; renewal is manual), and submit a payout destination after Courtney access is active. Payout details are encrypted while waiting for owner review, are entered manually in Courtney Tech, and show status on the account page. Operator fees are separate from hotspot customer payments, and SMS billing is not included. These website changes apply as soon as the website deploys; they do not need an app installer.

**Operator sign-in email tools.** Sign-in emails use a branded SYNTHNET design with the hosted logo, gradient bands, and subtle animation where the mail app supports it. The account page shows an owner-only **Sign-in email templates** panel to addresses in `OPERATOR_ADMIN_EMAILS`: choose each Supabase Auth email, edit the subject and HTML, see a live preview, and copy both into the Supabase dashboard. Edits stay in that browser only. The sign-in page now reminds operators to check their spam or junk folder, and sign-in links always use the production HTTPS address even if `SITE_URL` is set to localhost or a non-HTTPS value. Delivery can use custom SMTP (for example Resend) in Supabase with no app change needed.

**Rebuilt operator tour (v3).** The first-run tour starts once for each operator with a spotlight frame, progress dots, smooth scrolling, and keyboard control (arrow keys, Enter and Esc). Steps now point to the Operator account card and Desktop controls first, then cover payments, SMS, festive messages, portal style, updates, hotspot recovery, policy and the notification bell. **Replay tour** stays in the dashboard header. The new tour key makes every operator see the rebuilt tour once after this update.

**Seasonal operator greeting popup.** The dashboard shows animated greetings in date order: Christmas (15-25 December) with a tree, lights, and snow; Boxing Day (26 December) with gifts and confetti; a live New Year countdown (27-31 December) with days, hours, minutes, and seconds; then New Year (1-21 January, three weeks) with fireworks, stars, and the new year number. A greeting appears once per day, only after the dashboard unlocks, and waits for the operator tour to finish. This is a UI file and already arrives through automatic UI updates.

**Automatic dashboard and portal UI updates.** Installed v0.0.6 and newer apps check the SYNTHNET website for UI-only changes at startup and every 15 minutes. The app downloads changed dashboard or portal files over HTTPS, checks each file against the published SHA-256 manifest, and serves the verified copy on the next page load or refresh. The installed version stays the same, the installer is not replaced, and local operator data is not touched. If a download fails, the app keeps the previous verified UI or the bundled files. Set `SYNTHNET_UI_UPDATES=false` in `.env` to turn this off. Dashboard layout, tour text, and festive popups can arrive this way; Electron main code and server changes need an installer.

**Website details around releases and accounts.** The homepage announces the latest release in a modal, shows release artwork, explains which older releases are archived, links to the newest stable release, and shows platform icons. The navigation has an **Operator account** link with a NEW badge that hides after three link interactions. Billing options on the account page reflect which payment methods are currently enabled. Without an app update, these website changes are already live after deploy.

### Changed

**Account page experience.** The `/account` page is restyled as an operator workspace console with clear sections for linking a desktop, connected desktops, Courtney Tech access, and payout setup. The repeated "Back to SYNTHNET" link at the bottom is removed; the top link and brand link remain. Sign-in guidance tells operators to check spam or junk if the email does not arrive.

**Recovery and local data during this upgrade.** Installing v0.0.7 over an older version still keeps settings, packages, vouchers, payment records, notifications, and operator data in `%APPDATA%\SYNTHNET\data`. Before a newer version starts, SYNTHNET attempts an encrypted local recovery snapshot and stops before services start if that snapshot fails. The dashboard and the Alt menu both keep the manual backup and restore controls.

### Fixed

**Sign-in link address.** The sign-in link helper now falls back to `https://synthnetdesktop.anonymiketech.space/account` when `SITE_URL` is localhost or not HTTPS, so links from email do not open a local address.

### Upgrade notes

**Install v0.0.7 to turn on the dashboard controls.** The bridge for File, View, Account and Help buttons and the Operator account card is part of the desktop app, so these buttons work only after installing this build. The festive popups, the rebuilt v3 tour, the dashboard layout, and all website account changes do not wait for the installer: existing v0.0.6 installs receive the UI changes through automatic UI updates, and the website changes apply after deploy.

## [0.0.6] - 2026-12-18


### Added

**Encrypted local recovery points.** SYNTHNET creates a protected recovery snapshot before starting a newer app version. Operators can also create a backup or restore a verified snapshot from the desktop menus. Restore creates a separate pre-restore recovery point first.

**Seasonal portal messages and templates.** Operators can choose festive Christmas and New Year portal designs and messages to welcome customers and share offers.

**Replayable operator tour and help content.** Operators can replay the onboarding tour and review the desktop policy, terms, and FAQs.

### Changed

**Operator update prompts and notifications.** Scheduled checks prompt once for each new release. Operators can use the manual check to see the prompt again, and update notices in the notification bell link to the Updates & data safety panel. Downloading and installing remain operator-controlled; the app does not auto-download, install, or restart.

### Fixed

**Hotspot startup resilience.** Improved startup handling for Windows network state changes so the desktop can recover more reliably after Windows updates while keeping the internet gate in front of hotspot startup.

## [0.0.5] - 2026-11-10

<!-- Add plain-language notes under Unreleased. -->

### Fixed
**Provider and community link flow.** SMS.OTS, Courtney Tech, WhatsApp, Telegram, SYNTHNET website, and developer-contact links now open through a strict approved external-link policy from the desktop app. Unknown or insecure destinations remain blocked.

### Added
**Desktop update banner.** When the desktop app opens the SYNTHNET website, it passes its installed version. If a newer release is available, the website shows a private release-page banner. Dismissal is stored in local storage for that release and automatically expires when the installed version reaches the latest release.

**Mobile foundation without a public APK promise.** Added an internal shared API and mobile architecture contract. v0.0.5 does not build, advertise, or link an APK; the Windows desktop remains the local network-control layer.

## [0.0.4] - 2026-11-07


<!-- Add plain-language notes under Unreleased. -->

### Added

**In-app Courtney Tech setup.** Operators can now enter their own Courtney Tech API key, API secret, and numeric payment account ID directly in the desktop Admin dashboard. Values are validated, written only to the local `.env`, applied immediately, and never returned to the dashboard or public website.

**Official update communities.** The desktop support card and public sharing page now link to the SYNTHNET WhatsApp channel, WhatsApp community, and Telegram channel with real brand icons.

**Live status and safer update visibility.** The public status page now has a reference-inspired service overview, uptime summary, and live incident timeline. The desktop app announces newer releases at startup, in the notification center, and in a dedicated Updates & data safety panel. After an upgrade, it confirms that local operator data was preserved.

## [0.0.3] - 2026-11-07


### Fixed

**More reliable first-run internet gate setup.** WinDivert downloads now use an isolated temporary staging folder, retry incomplete downloads, validate both x64 driver files before activation, and avoid reusing stale archives from interrupted setup attempts. Failure messages now explain likely Windows Security, antivirus, permissions, and locked-file causes without allowing the hotspot to start with an inactive gate.

**Credential setup guidance.** The Admin dashboard and application guide now explain the Courtney Tech API key, API secret, numeric account ID, SMS.OTS token, and approved sender ID setup in a clear sequence. Provider credentials remain local to the operator's computer and are never displayed or sent to the public website.

**Cleaner update flow.** Existing installations check for a newer release shortly after the Admin dashboard opens. Administrators receive a clear update dialog with a private SYNTHNET release page, download instructions, and a Later option; the background check remains available every six hours and from Help > Check for updates.

**Guided desktop onboarding.** The desktop Admin dashboard now opens a first-run operator tour covering the gate, connected devices, payments, SMS, notifications, and support tools. The public website remains tour-free for a cleaner release experience.

## [0.0.2] - 2026-11-07



### Added

**Automatic update notifications.** SYNTHNET now checks the private release service shortly after startup and every six hours thereafter. When a newer version is published, Windows shows a native notification with a direct link to the private SYNTHNET release page.

**Manual update check.** Use **Help → Check for updates** whenever you want to check immediately instead of waiting for the next scheduled check.

**Safe update behavior.** Update checks are non-blocking, tolerate offline use, compare semantic versions correctly, and remember the last notified release so the same update does not interrupt you repeatedly.

**Private release pages.** Update notifications open SYNTHNET’s own release page with the current features, notes, download action, and earlier releases. Users do not need to visit the GitHub repository.

**Developer support and feature requests.** The desktop Help menu now includes a direct contact action for bug reports, ideas, and feature requests at anonymiketech@gmail.com.

**Operator support card.** The admin dashboard now includes a visible “Build with me” contact card so operators can quickly report an issue or suggest an improvement.

**Founder story and product context.** The public website now explains the thought behind SYNTHNET: building something useful from the tools already available, turning a “could this earn money?” idea into a practical local-first hotspot product, and encouraging other operators to make their own connection work harder.

### Changed

**More useful release experience.** The website’s release history and internal release detail pages now provide a clearer path from a new version notification to its notes and installer.

**Responsive website polish.** The public website keeps its dark SYNTHNET visual system across desktop, tablet, and mobile layouts, including the new founder story and release pages.

**Installer continuity.** Existing user data remains in `%APPDATA%\SYNTHNET\data` while users install the new version over the previous version.

### Fixed

**Repeated update prompts.** The desktop app no longer uses a one-time startup-only update check. It now handles future releases consistently across startup, scheduled checks, and manual checks.

**Offline startup resilience.** A failed or unavailable release service cannot prevent the local dashboard, hotspot, or internet gate from starting.

## [0.0.1] - 2026-11-06

### Added

**First public SYNTHNET Desktop release.** Run a local-first paid Wi-Fi hotspot with the Windows desktop dashboard, guest portal, package access, device visibility, and local configuration.

**Branded Windows installer.** The installer uses the SYNTHNET brand artwork, requests the administrator permission required for hotspot control, offers installation-directory and shortcut choices, and can launch SYNTHNET after setup.

**Release-aware website.** The desktop app opens the SYNTHNET website on launch, and a new installation or version update opens the release history so users can see the current build, past releases, and release notes.

**Developer support contact.** Product and installation questions can be sent to anonymiketech@gmail.com.

## [0.10.0] - 2026-10-25

### Added

**Add a TV by MAC address.** Register TVs and other devices that cannot open a sign-in page by their MAC address.

**Link a TV from the dashboard.** Admins can link a named TV to a customer's active package from My devices.

**Help for finding MAC addresses.** The My devices screen explains where to find a TV's MAC address.

### Changed

**TVs are not bumped by other devices.** A customer's TV stays linked to its package when the same customer connects another device.

## [0.9.0] - 2026-10-21

### Added

**SMS receipts and reminders.** Customers receive payment receipts, expiry reminders, outage notices, voucher and award messages, broadcasts, and offers.

**Time-of-day greeting.** The portal greets customers with the right Nairobi-time morning, afternoon, evening, or night message.

**Payment popup.** Customers see clear progress while an M-Pesa payment is being confirmed.

**Reconnect by number and SMS code.** Remembered devices can reconnect with the customer's M-Pesa number and a six-digit SMS code.

**My devices.** Customers can see and manage their remembered devices.

**Business overview.** Admins can review income, growth, weekly activity, packages, and busiest hours.

**Daily earnings pies and profit.** The dashboard shows daily earnings categories plus revenue, costs, and profit.

**Notification bell.** Important payments and problems ring the bell while routine activity stays in quiet history.

**Connection sound.** Choose from built-in sounds or upload a short custom clip.

**Windows installer.** Install SYNTHNET Desktop with the Windows installer.

### Fixed

**Payment confirmation happens on the server.** A customer can close the payment page without losing a confirmed connection.

**Laptop is recorded as a phone.** Laptop connections are classified correctly for reconnect and device history.

**Tray icon is included.** The packaged app now keeps its tray icon.
