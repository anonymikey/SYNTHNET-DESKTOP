# SynthNetGo — Android-first mobile app plan

Name: SynthNetGo. Platform: Android first (API 26+), iOS later.
Shared website: same site as SYNTHNET Desktop (https://synthnetdesktop.anonymiketech.space).
Operator account: deferred to a future phase.

## Product shape

SynthNetGo is a mobile hotspot manager. It turns an Android phone into a paid Wi-Fi hotspot with a captive portal, M-Pesa payments, and SMS notifications. It takes most features from SYNTHNET Desktop and keeps the same website for both apps.

## Features taken from SYNTHNET Desktop

- Captive portal with package list and payment flow.
- M-Pesa STK push payments via Courtney Tech (operator's own credentials).
- SMS notifications via Olympus SMS (OTS), same templates and outbox.
- Vouchers, reconnect by phone number, and My devices.
- Award free time, outage record/restore, package timers.
- Portal themes and greeting (time of day).
- Income and business overview, notification bell.
- Portal content and prices editing.
- TV by MAC address support where the phone can see the ARP table.
- Recovery backups of local data.

## Android platform limits (be honest)

- Android stock builds do not allow transparent packet gating of hotspot clients without root. A `VpnService` only covers apps on the operator phone.
- Paid hotspot gate: the app starts a `LocalOnlyHotspot`, so clients have no direct internet. A gated proxy on the phone lets only paid client IP addresses reach the internet through HTTP and HTTPS. Clients set the Wi-Fi proxy after they pay. Unpaid clients reach only the portal.
- Limits of the paid hotspot gate: apps that ignore the Wi-Fi proxy setting, and protocols that need a direct connection (UDP, many games), do not get internet. The phone's normal hotspot is not gated. Fully transparent enforcement needs a separate gate router or root.
- Some phones (Samsung/Xiaomi) restrict hotspot APIs; test on real devices.
- WinDivert-style gate is not available on Android; the local gate proxy is the replacement.

## Architecture

- Language: Kotlin. UI: Jetpack Compose. Min SDK 26, target SDK 34.
- Local HTTP server: embedded (Ktor or NanoHTTPD) serving the bundled portal and admin HTML from assets.
- Reuse existing web UI: copy `public/` and `admin-ui/` into `app/src/main/assets/`.
- Backend: port `src/*.js` logic to Kotlin, or run Node via nodejs-mobile. Decision pending (see open questions).
- Data: local SQLite/Room + encrypted SharedPreferences, stored in app-private storage. Recovery backup to a user-chosen file.
- Network: outbound HTTPS only. No router ports exposed.

## Shared website

- Same site as desktop. Add a "Get SynthNetGo (Android)" link on the release/download area when an APK is published.
- Release metadata reused; no separate site.

## What we do NOT build now

- Operator account linking and managed entitlement.
- iOS app.
- Cloud ISP features (separate platform).

## Phases

1. Plan and architecture doc (this file). Decide backend approach.
2. Android project scaffold + Gradle + GitHub Actions APK build.
3. Port core backend: settings, packages, vouchers, sessions.
4. Captive portal + payment flow + SMS.
5. Admin dashboard UI (WebView over local server).
6. Themes, greeting, income, notifications.
7. Recovery backups and updates.
8. Testing on real devices and release.

## Open questions

1. Backend approach: **decided — rewrite in Kotlin** (native). Port `src/*.js` logic incrementally.
2. Should the app ship its own embedded server, or be a client to a small local "agent" process?
3. Target Android version floor and which phone vendors to support first?
