# SYNTHNET Desktop dashboard redesign

**Status:** Local UI increment implemented and previewed; no commit, push, deployment, or release.

## Design direction

Use MyPublicWiFi's screenshots as usability inspiration: a persistent icon navigation rail, clearly named work areas, prominent hotspot controls, and visible network status. Keep SYNTHNET's own visual identity. The provided page returned HTTP 403 in the browser, but the indexed official screenshot gallery showed the relevant desktop layouts. [1]

SYNTHNET's first increment adds a responsive navigation rail, a control-room welcome banner, shortcuts to existing dashboard sections, and a four-card network-status strip directly below the hero. It keeps the existing admin controls and API behavior. Navigation scrolls to the current sections; it does not yet replace the long dashboard with separate hidden screens.

## Data-preservation boundary

Electron presents `admin-ui/index.html` in its local window. Operator data is stored separately from the installed application under `app.getPath('userData')/data`, currently `%APPDATA%\SYNTHNET\data`. The app ID remains `com.synthnet.hotspot`; the Electron product name remains `SYNTHNET`.

The redesign leaves that path, `config/portal.json`, voucher/payment records, notification history, SMS state, outage state, themes, provider settings, and existing server APIs unchanged. The new navigation code uses neither local storage nor a new database. Styling and layout changes must not become a reason to clear or rewrite operator files.

## Preview and validation

The final disposable preview was inspected at a 1280px desktop viewport. The four status cards appear immediately after the hero, and the rail link scrolls to the status section. A 375px narrow preview had a 371px content viewport and a 356px document width, with no page-wide horizontal overflow. Both layouts showed four status cards and no duplicate element IDs.

The final root suite passed 127 tests and the website suite passed 50 tests. JavaScript syntax checks, package/config JSON parsing, and `git diff --check` passed. No `/isp` page or route files were changed. The disposable preview used a synthetic token and temporary data only.

## Release checks

Before release, test the installer update against a copy of a representative existing `SYNTHNET\data` folder. Verify the app opens the same user-data path and that settings, packages, vouchers, payments, clients, SMS configuration, notification history, themes, and outage records remain readable. Keep a restorable backup before testing. If a later feature requires a data-format change, add an explicit versioned migration with validation and recovery; do not silently reset files.

The Windows x64 installer-upgrade test with real operator data and real Electron secure-storage behavior remains outstanding. The Linux preview and synthetic fixture do not replace that acceptance test. User review of the visual design is also still required before release.

## References

[1]: https://mypublicwifi.com/publicwifi/ "MyPublicWiFi product and screenshot gallery"
