# SYNTHNET Desktop policy, terms and FAQs

**Status:** Draft for product-owner and qualified legal review. This is not yet an approved contract or a record of operator acceptance.

**Draft date:** 17 December 2026
**Product:** SYNTHNET Desktop for Windows

Before publishing this as final, the product owner must confirm the legal business name and address, governing jurisdiction, final service/refund terms, privacy rights and retention process, software licence, and any liability or warranty language. Provider permission for centrally managed Courtney Tech and BlessedTexts services is still being verified. Keep those managed integrations disabled until their stated prerequisites are met.

## Desktop privacy policy — draft

### Who operates the hotspot

SYNTHNET Desktop is a tool for an operator to manage a local Wi-Fi hotspot. The operator decides which customers may connect, what packages and prices to offer, what notices to show, and how to handle customer questions, payment disputes, refunds, and privacy requests. SYNTHNET is not the operator of each local hotspot.

### Information stored on the Windows computer

Operational information is stored on the Windows computer running the app, including portal settings, packages, vouchers, payment records, device/session information, notifications, SMS settings and logs, and operator activity. App files are kept under the SYNTHNET application-data area, including `%APPDATA%\SYNTHNET\data`.

BYO provider credentials are saved in the computer's local settings. Anyone with access to the Windows account or its files may be able to access or misuse local information. Protect the computer with a strong Windows sign-in, restrict access, and do not send credentials or customer records through public channels.

### Online features and third parties

The local dashboard can operate without an operator website account. Optional account linking, billing, or managed-service features may send the minimum information needed for the requested account or transaction to SYNTHNET's website services. Availability depends on the installed build and account status. The Desktop app does not ask operators for their email password or M-Pesa PIN.

When an operator uses their own payment or SMS provider account, the relevant transaction or message is sent to that provider. Providers have separate terms, fees, availability, and data practices. A managed-service flow, if enabled for an operator, is separate from a BYO integration and may process required transaction or messaging data through SYNTHNET's server-side provider accounts. It must not be described as active when the app or account does not show it as available.

### Recovery backups

Before starting a newer app version, SYNTHNET attempts to create an encrypted local recovery snapshot. Operators can also create one from **Desktop controls → File** inside the dashboard (or press Alt on Windows to show the old menu bar and use File). Restore replaces the current local data after confirmation and restart; SYNTHNET creates a separate pre-restore snapshot first.

Snapshots are encrypted and protected with Windows secure storage (DPAPI). They are intended for the same Windows user profile that created them. They are not cloud backups and are not portable to another PC or Windows profile. Normal settings edits do not automatically create a snapshot. Keep Windows secure and maintain any separate backup required for your business.

### Customer information and marketing

Operators are responsible for giving customers appropriate notices and handling requests about customer information. Operators must use promotional SMS only where permitted, message customers who have bought from them, and add anyone who asks to stop to the app's do-not-message list. The current SMS workflow does not provide an automatic inbound STOP process.

### Support and requests

Contact `anonymiketech@gmail.com` for product or security questions. Do not include passwords, API keys, PINs, customer lists, or full transaction exports in an initial message. A final privacy notice still needs an owner-approved process for access, correction, deletion, retention, and complaints.

## Terms of use and operator agreement — draft

### Scope and account ownership

The operator uses SYNTHNET Desktop to manage their own hotspot. The operator is responsible for the hotspot, network connection, packages, prices, customer communications, and the way customer payments are collected and handled. The operator must keep admin access and provider credentials secure.

### Lawful and responsible use

Use the software only on networks and devices you are authorized to manage. Follow the laws, licence conditions, provider rules, messaging requirements, consumer protections, tax requirements, and privacy requirements that apply to your operation. Do not use the app to send unlawful messages, access another person's network, or misrepresent an offer.

### Provider accounts and service boundaries

Courtney Tech and SMS providers are separate services. BYO integrations use credentials and account settings supplied by the operator. Any managed option is distinct, may be unavailable or disabled, and is subject to the displayed eligibility, price, provider terms, and account status. Do not assume that a managed feature is active unless the app or account page confirms it.

The operator subscription price for Courtney access is KSh 400 per month or KSh 3,000 per year where that billing option is offered. It covers operator access to that service only. SMS is not included. Hotspot-customer package charges are separate and are not operator subscription payments. Those customer payments must settle to the operator's own approved Courtney destination; SYNTHNET's operator-billing destination is not a fallback. The checkout or account page must show the current available payment method and amount before payment. Renewals are manually initiated; the current implementation does not automatically renew a paid period.

### Customer sales and promotional messages

The operator sets hotspot package prices and decides which customers receive service. SYNTHNET does not guarantee customer demand or revenue. The operator is responsible for accurate package descriptions, customer support, payment disputes, refunds, and any legally required consent or opt-out handling. Review each promotional message and recipient list before sending. The app displays a confirmation before queueing a broadcast and skips numbers in the do-not-message list.

### Updates, backups, and service limits

An app-version upgrade attempts to create a recovery snapshot before app services start. The operator remains responsible for keeping the Windows computer available, protecting credentials, and maintaining a backup strategy. A restore replaces current local data after confirmation. Hotspot operation depends on Windows, hardware, the network provider, internet connectivity, and third-party services.

SYNTHNET does not promise revenue, payment approval, SMS delivery, internet availability, compatibility with every Windows configuration, or uninterrupted service. Windows updates, provider outages, account limits, and network conditions can affect operation. The app may stop hotspot startup when its internet gate is unavailable to avoid allowing unpaid devices through.

### Draft status and items awaiting approval

This text has not been approved as a final legal agreement. The final version requires owner and legal review of the business identity, governing law, software licence, cancellation/refund rules, privacy request and retention process, consumer disclosures, and any warranties or limits of liability. It does not create a click-through acceptance flow in Desktop.

## Operator FAQ

### Where does Desktop keep my operator data?

Local operational files are stored under `%APPDATA%\SYNTHNET\data` on the Windows computer. Keep access to the Windows profile restricted. Some optional account or managed-service actions use the SYNTHNET website and provider services.

### Does an update erase my settings or customer records?

The installer does not include the local data folder. Before a newer app version starts, Desktop attempts to create an encrypted recovery snapshot. If that required snapshot fails, the app stops before its services start. This safeguard reduces update risk but does not replace a separate business backup.

### How do I make or restore a backup?

Open **Desktop controls → File** in the dashboard and choose **Create encrypted recovery backup now** to make one. Choose **Restore from recovery backup…** to inspect and select a snapshot. On Windows, you can also press **Alt** to show the old menu bar and use File there. Restore requires confirmation and restart, replaces the current data, and first creates a pre-restore snapshot. Use the same Windows profile that created the backup.

### Why will the hotspot not start after Windows Update?

Windows may need time to restore the internet profile or finish changing tethering state. Reconnect the uplink, wait briefly, then choose **Start hotspot** in Network controls. If it still fails, check **Settings → Network & internet → Mobile hotspot** and read the Windows status shown by SYNTHNET. If the internet gate is off, follow its error and do not bypass it.

### How can customers open the sign-in portal?

Join the hotspot and open the sign-in notification. If the phone does not show it, open the hotspot sign-in address in a browser. The operating system controls whether its notification appears. An active internet gate still requires a valid package or voucher.

### What does the festive message studio do?

It provides editable holiday and offer wording. You can copy it for a poster or prefill the existing SMS broadcast composer. It does not create artwork or send anything by itself. Replace bracketed offer prompts with accurate prices and dates before use.

### Who may receive a promotional SMS?

The operator must follow applicable messaging rules, send promotional messages only to their own customers where permitted, and honor requests to stop by adding the number to **Do not message**. The broadcast workflow skips those numbers and asks for confirmation before queueing.

### Are Courtney Tech operator fees the same as hotspot package payments?

No. The operator access fee, where offered, is separate from money collected for the operator's hotspot packages. SMS is also separate from the Courtney access subscription. The account or checkout page shows the active payment options.

### Where are the File, View, Account and Help menus?

They are inside the dashboard under **Desktop controls**. On Windows, press **Alt** to show the old top menu bar. The **Operator account** card holds the link, status, manage and unlink actions. In a normal browser, desktop-only buttons show a clear note and stay off.

### Where can I replay the onboarding tour?

Use **Replay tour** in the top-right dashboard bar. The rebuilt v3 tour starts once for each operator and can be started again after it has been completed or skipped.

### Is SYNTHNET ISP Network part of this Windows app?

No. The ISP Network workspace at `/isp` is a separate product and is not changed by this Desktop guide or tour.
