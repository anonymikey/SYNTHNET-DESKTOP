'use strict';
(function () {
  const $ = (selector, root) => (root || document).querySelector(selector);
  const menu = $('.menu-toggle');
  const mobileNav = $('#mobile-nav');
  if (menu && mobileNav) {
    menu.addEventListener('click', function () {
      const expanded = menu.getAttribute('aria-expanded') === 'true';
      menu.setAttribute('aria-expanded', String(!expanded));
      menu.setAttribute('aria-label', expanded ? 'Open navigation menu' : 'Close navigation menu');
      mobileNav.hidden = expanded;
    });
    mobileNav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
      menu.setAttribute('aria-expanded', 'false');
      menu.setAttribute('aria-label', 'Open navigation menu');
      mobileNav.hidden = true;
    }));
  }

  const accountBadgeLinks = document.querySelectorAll('[data-account-new-link]');
  const accountBadgeStorageKey = 'synthnet:operator-account-new:interactions';
  const accountBadgeDismissAfter = 3;
  let accountBadgeInteractions = 0;
  const hideAccountNewBadges = () => accountBadgeLinks.forEach((link) => {
    const badge = link.querySelector('.nav-account-new-badge');
    if (badge) badge.remove();
  });
  try { accountBadgeInteractions = Math.max(0, Number(localStorage.getItem(accountBadgeStorageKey)) || 0); } catch { /* keep navigation working when storage is unavailable */ }
  if (accountBadgeInteractions >= accountBadgeDismissAfter) hideAccountNewBadges();
  else accountBadgeLinks.forEach((link) => link.addEventListener('click', () => {
    accountBadgeInteractions = Math.min(accountBadgeDismissAfter, accountBadgeInteractions + 1);
    try { localStorage.setItem(accountBadgeStorageKey, String(accountBadgeInteractions)); } catch { /* count this page session even if storage is unavailable */ }
    if (accountBadgeInteractions >= accountBadgeDismissAfter) hideAccountNewBadges();
  }));

  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const safeMarkdown = (value) => escapeHtml(String(value || '').slice(0, 6000))
    .replace(/^### (.+)$/gm, '<strong>$1</strong>')
    .replace(/^## (.+)$/gm, '<strong>$1</strong>')
    .replace(/^# (.+)$/gm, '<strong>$1</strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const formatDate = (value) => {
    if (!value) return 'Date not published';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date not published' : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
  };
  const status = $('#release-state');
  const history = $('#release-history');
  const download = $('#download-button');
  const releaseLink = $('#release-link');
  const downloadMetric = $('#download-metric');
  const currentDownloadCount = $('#current-download-count');
  const totalDownloadCount = $('#total-download-count');
  const desktopBanner = $('#desktop-update-banner');
  const desktopBannerTitle = $('#desktop-update-title');
  const desktopBannerCopy = $('#desktop-update-copy');
  const desktopBannerLink = $('#desktop-update-link');
  const desktopBannerDismiss = $('#desktop-update-dismiss');
  const releaseAnnouncement = $('#release-announcement');
  const announcementDialog = $('.release-announcement-dialog', releaseAnnouncement);
  const announcementVersion = $('#release-announcement-version');
  const announcementName = $('#release-announcement-name');
  const announcementLink = $('#release-announcement-link');
  const announcementClose = $('#release-announcement-close');
  const announcementLater = $('#release-announcement-later');
  const announcementBackdrop = $('.release-announcement-backdrop', releaseAnnouncement);
  let activeAnnouncementVersion = '';
  let announcementFocusReturn = null;
  const desktopQuery = new URLSearchParams(window.location.search);
  const installedDesktopVersion = desktopQuery.get('appVersion');
  const compareVersions = (left, right) => {
    const a = String(left || '').replace(/^v/i, '').split('-')[0].split('.').map((part) => Number(part) || 0);
    const b = String(right || '').replace(/^v/i, '').split('-')[0].split('.').map((part) => Number(part) || 0);
    for (let i = 0; i < 3; i += 1) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0); }
    return 0;
  };
  const bannerStorageKey = (version) => `synthnet:desktop-update:${String(version || '').replace(/^v/i, '')}`;
  const hideDesktopBanner = () => { if (desktopBanner) desktopBanner.hidden = true; };
  const announcementStorageKey = (version) => `synthnet:release-announcement:${String(version || '').replace(/^v/i, '')}`;
  const closeReleaseAnnouncement = (remember) => {
    if (!releaseAnnouncement || releaseAnnouncement.hidden) return;
    if (remember && activeAnnouncementVersion) { try { localStorage.setItem(announcementStorageKey(activeAnnouncementVersion), 'dismissed'); } catch { /* keep dismissal functional when storage is unavailable */ } }
    releaseAnnouncement.hidden = true;
    document.body.classList.remove('has-release-announcement');
    if (announcementFocusReturn && typeof announcementFocusReturn.focus === 'function') announcementFocusReturn.focus();
    activeAnnouncementVersion = '';
  };
  const renderReleaseAnnouncement = (release) => {
    if (!releaseAnnouncement || !announcementDialog || !release || !(release.version || release.tag)) return;
    const version = String(release.version || release.tag).replace(/^v/i, '');
    try { if (localStorage.getItem(announcementStorageKey(version)) === 'dismissed') return; } catch { /* show the announcement if storage is unavailable */ }
    activeAnnouncementVersion = version;
    announcementVersion.textContent = `v${version}`;
    announcementName.textContent = String(release.name || `SYNTHNET v${version}`);
    announcementLink.href = `/release?version=${encodeURIComponent(release.version || release.tag)}&from=release-announcement`;
    announcementFocusReturn = document.activeElement;
    releaseAnnouncement.hidden = false;
    document.body.classList.add('has-release-announcement');
    if (announcementClose) announcementClose.focus();
  };
  [announcementClose, announcementLater].forEach((button) => { if (button) button.addEventListener('click', () => closeReleaseAnnouncement(true)); });
  if (announcementLink) announcementLink.addEventListener('click', () => { if (activeAnnouncementVersion) { try { localStorage.setItem(announcementStorageKey(activeAnnouncementVersion), 'dismissed'); } catch { /* navigation still works */ } } });
  if (announcementBackdrop) announcementBackdrop.addEventListener('click', (event) => { if (event.target === announcementBackdrop) closeReleaseAnnouncement(true); });
  document.addEventListener('keydown', (event) => {
    if (!releaseAnnouncement || releaseAnnouncement.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); closeReleaseAnnouncement(true); return; }
    if (event.key !== 'Tab' || !announcementDialog) return;
    const focusable = Array.from(announcementDialog.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'));
    if (!focusable.length) { event.preventDefault(); announcementDialog.focus(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === announcementDialog)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  const renderDesktopUpdateBanner = (release) => {
    if (!desktopBanner || !installedDesktopVersion || !release || !release.version) return hideDesktopBanner();
    const latestVersion = String(release.version).replace(/^v/i, '');
    const key = bannerStorageKey(latestVersion);
    try {
      Object.keys(localStorage).filter((entry) => entry.startsWith('synthnet:desktop-update:') && entry !== key).forEach((entry) => localStorage.removeItem(entry));
      if (compareVersions(latestVersion, installedDesktopVersion) <= 0) { localStorage.removeItem(key); return hideDesktopBanner(); }
      if (localStorage.getItem(key) === 'dismissed') return hideDesktopBanner();
    } catch { /* private browsing can disable localStorage; the banner should still work */ }
    desktopBannerTitle.textContent = `SYNTHNET v${latestVersion} is ready for your desktop.`;
    desktopBannerCopy.textContent = `You are running v${String(installedDesktopVersion).replace(/^v/i, '')}. Open the private release page to update and keep your local data safe.`;
    desktopBannerLink.href = `/release?version=${encodeURIComponent(latestVersion)}&from=desktop-update`;
    desktopBanner.hidden = false;
    if (desktopBannerDismiss) desktopBannerDismiss.onclick = () => { try { localStorage.setItem(key, 'dismissed'); } catch {} hideDesktopBanner(); };
  };
  const setStatus = (text, mode) => { if (status) { status.className = `release-state ${mode || ''}`; status.textContent = text; } };
  const api = (path) => fetch(path, { headers: { accept: 'application/json' } }).then((response) => { if (!response.ok) throw new Error('request failed'); return response.json(); });
  const renderDownloadMetric = (release, releases) => {
    if (!downloadMetric || !release || !release.installer) return;
    const current = Number(release.installer.downloads);
    const total = Array.isArray(releases) ? releases.reduce((sum, item) => sum + (item && item.installer ? Number(item.installer.downloads) || 0 : 0), 0) : current;
    if (!Number.isFinite(current) || !Number.isFinite(total)) return;
    if (currentDownloadCount) currentDownloadCount.textContent = new Intl.NumberFormat().format(current);
    if (totalDownloadCount) totalDownloadCount.textContent = new Intl.NumberFormat().format(total);
    downloadMetric.hidden = false;
  };
  const renderRelease = (release) => {
    if (!release) return;
    const version = release.version ? `v${escapeHtml(release.version)}` : 'Latest release';
    setStatus(`${version} · published ${formatDate(release.publishedAt)}`, 'is-ready');
    if (download) { download.classList.remove('is-disabled'); download.removeAttribute('aria-disabled'); download.href = `/api/download?version=${encodeURIComponent(release.version || release.tag || '')}`; }
    if (releaseLink) { releaseLink.href = `/release?version=${encodeURIComponent(release.version || release.tag || '')}`; releaseLink.removeAttribute('target'); releaseLink.removeAttribute('rel'); releaseLink.textContent = `View ${version} release details →`; releaseLink.setAttribute('aria-label', `View ${version} release details`); }
  };
  const renderHistory = (releases) => {
    if (!history) return;
    if (!Array.isArray(releases) || !releases.length) { history.innerHTML = '<p class="history-loading">No published releases are available yet.</p>'; return; }
    const latest = releases.find((release) => !release.prerelease && release.installer) || releases.find((release) => !release.prerelease) || releases[0];
    const latestVersion = String(latest.version || latest.tag || '').replace(/^v/i, '');
    const latestUrl = `/release?version=${encodeURIComponent(latest.version || latest.tag || '')}`;
    const desktopIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3.25" y="3.5" width="17.5" height="13" rx="1.8"></rect><path d="M8 20.5h8M12 16.5v4"></path></svg>';
    const platformBadges = `<div class="release-platform-badges" role="group" aria-label="Supported platform: Windows 10 and Windows 11, x64"><span class="release-platform-badge">${desktopIcon}<span>Windows 10</span></span><span class="release-platform-badge">${desktopIcon}<span>Windows 11</span></span><span class="release-platform-arch">x64</span></div>`;
    const archiveNotice = releases.some((release) => release !== latest) ? `<aside class="release-archive-notice release-history-notice" role="note"><span class="release-archive-icon" aria-hidden="true">!</span><div><strong>Older releases are archived</strong><p>Previous versions are no longer maintained by SYNTHNET and may be unsafe or miss important fixes. Always choose the newest stable release: <a href="${latestUrl}">v${escapeHtml(latestVersion)}</a>.</p></div></aside>` : '';
    history.innerHTML = `${archiveNotice}${releases.map((release) => { const releaseVersion = String(release.version || release.tag || '').replace(/^v/i, ''); const version = `v${releaseVersion || 'release'}`; const pageLabel = `View ${version} release details`; const internalUrl = `/release?version=${encodeURIComponent(release.version || release.tag || '')}`; const state = release.prerelease ? '<span class="release-state-label is-prerelease">PRE-RELEASE</span>' : release === latest ? '<span class="release-state-label is-current">LATEST STABLE</span>' : '<span class="release-state-label is-archived">ARCHIVED</span>'; return `<article class="release-item"><div><div class="release-date">${escapeHtml(formatDate(release.publishedAt))}</div><div class="release-tag">${escapeHtml(release.tag || version)}</div>${state}</div><div><h3>${escapeHtml(release.name || 'SYNTHNET release')}</h3>${platformBadges}<p>${safeMarkdown(release.notes || 'Release notes were not provided.')}</p></div><a class="release-link" href="${internalUrl}" aria-label="${escapeHtml(pageLabel)}">${escapeHtml(pageLabel)} ↗</a></article>`; }).join('')}`;
  };
  const latestRequest = api('/api/latest');
  latestRequest.then((latest) => renderReleaseAnnouncement(latest.release)).catch(() => {});
  Promise.all([latestRequest, api('/api/releases')]).then(([latest, all]) => { renderRelease(latest.release); renderDownloadMetric(latest.release, all.releases); renderDesktopUpdateBanner(latest.release); renderHistory(all.releases); if (all.stale || latest.stale) setStatus(`${latest.release && latest.release.version ? `v${latest.release.version}` : 'Latest release'} · cached release metadata`, 'is-ready'); }).catch(() => { hideDesktopBanner(); setStatus('Release metadata is temporarily unavailable. Try again later.', 'is-error'); if (history) history.innerHTML = '<p class="history-loading">Release history is temporarily unavailable. The page is still available for browsing.</p>'; });
  const year = $('#year'); if (year) year.textContent = String(new Date().getFullYear());

}());
