# SYNTHNET Desktop

SYNTHNET Desktop is a Windows 10/11 x64 Electron application for running a paid Wi-Fi hotspot with a captive portal, M-Pesa STK push payments, SMS notifications, reconnect codes, TV-by-MAC support, and an admin dashboard. Customer and business data stays on the owner's PC.

## Everyday commands

```bash
npm ci
npm test
npm run test:site
npm run release -- patch --dry-run
```

For the full app guide, see [`docs/APP-GUIDE.md`](docs/APP-GUIDE.md). For releasing a version, see [`docs/RELEASING.md`](docs/RELEASING.md).
The desktop privacy policy, operator terms, and FAQs are available in the dashboard and as a [review draft](docs/DESKTOP-POLICY-TERMS-FAQ.md); they need owner and qualified legal review before being treated as final.

## Onboard an operator

Operator accounts for SYNTHNET Desktop are managed at [synthnetdesktop.anonymiketech.space/account](https://synthnetdesktop.anonymiketech.space/account). This account area is separate from the ISP Network page at `/isp`.

1. Ask the operator to open the account page, enter their own email address, and request a secure sign-in link. They should open the one-time link from their own inbox and never forward or share it.
2. In SYNTHNET Desktop, open the **Operator account** card in the dashboard and choose **Link this desktop…** (or press Alt and use Account → Link this desktop…). The app displays a 12-character pairing code.
3. While signed in on the account page, enter that code, confirm the desktop name, and approve the device. Return to Desktop to finish linking.
4. The operator can view or revoke linked desktops from the account page. Revoke access if a computer is lost or no longer trusted.
5. Courtney Tech access is KSh 400 per month or KSh 3,000 per year. The operator should use only the payment method shown as available and should not start another payment while an earlier one is pending. These operator fees go to SYNTHNET. Hotspot-customer payments remain a separate flow and settle to the operator's approved Courtney destination. SMS is not included in the subscription; separate managed SMS billing is not enabled yet.
6. After Courtney access is active, the operator can submit their M-Pesa Till, Paybill, or bank destination on the account page. They must review and acknowledge the data-use notice. SYNTHNET reviews the request and manually configures the matching Courtney account; operators should check the account page for status because no email notification is sent.

Never ask an operator for their email password, one-time sign-in link, M-Pesa PIN, or provider API credentials. Operators should submit payout details only through the authenticated HTTPS account page, not chat or email.

The app requires Windows Administrator rights for network-level hotspot and internet-gate control. The installer is not code-signed yet, so Windows SmartScreen may require **More info → Run anyway**.

## Automatic UI updates

The dashboard and guest portal UI files (HTML, CSS, JS) are published on the SYNTHNET website at `/desktop-ui/` with a SHA-256 manifest. Installed apps (v0.0.6 and later) check the manifest at startup and every 15 minutes, download changed files over HTTPS, verify them, and serve the verified copy on the next page load or refresh. The app version stays the same and local data is not changed. If a download fails, the app keeps the previous verified UI or the bundled files. Set `SYNTHNET_UI_UPDATES=false` in `.env` to turn this off.

To publish a simple UI update without a new installer: edit `admin-ui/*` or the portal UI files in `public/*`, run `npm run sync:desktop-ui` to refresh `website/src/desktop-ui` and its manifest, then push so Vercel deploys the site. Tests fail if the website copy is out of date. Electron main code, server logic, and other files still need a normal release.

## Local data recovery

Before SYNTHNET starts a newer app version, it creates an encrypted recovery snapshot of the local `data` folder. The snapshot is made before the updated app loads its services or migrates data. If Windows secure storage is unavailable or the backup cannot be completed, the upgraded app stops before starting those services; the operator's existing data is left in place. Re-launch SYNTHNET after resolving the reported issue. Repeating the same version transition does not create duplicate upgrade snapshots.

Operators can also choose **File → Create encrypted recovery backup now** before making a risky configuration change. To restore one, choose **File → Restore from recovery backup…**, select a valid snapshot, confirm the replacement, and restart when prompted. SYNTHNET verifies the backup and creates a separate pre-restore recovery point before replacing the data folder. Restore runs before app services start. Keep the app closed during this operation; if startup reports a restore failure, do not delete any `.data-before-restore-*` folder.

Recovery snapshots are local-only, encrypted per file, and authenticated for integrity. The encryption key is protected by Windows secure storage (DPAPI), so snapshots are intended for restoration by the same Windows user profile on the same installation. They are not cloud backups and are not portable to another Windows account or PC. Treat the profile and backups as sensitive because they contain operator settings, credentials, customer/payment records, and other data. SYNTHNET keeps up to five recent snapshots, pruning older ones when a new snapshot is made; restore also makes a pre-restore snapshot. Normal settings edits do not make a new snapshot automatically—the automatic recovery point is tied to an app-version upgrade, while manual backups are available in the File menu.
