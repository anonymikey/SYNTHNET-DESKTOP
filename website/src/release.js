'use strict';
(function () {
  const root = document.querySelector('#release-detail');
  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const normalizeVersion = (value) => String(value || '').replace(/^v/i, '').toLowerCase();
  const safeMarkdown = (value) => escapeHtml(String(value || 'Release notes were not provided.').slice(0, 12000))
    .replace(/^### (.+)$/gm, '<h3>$1</h3>').replace(/^## (.+)$/gm, '<h2>$1</h2>').replace(/^# (.+)$/gm, '<h2>$1</h2>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>');
  const date = (value) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? 'Date not published' : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', day: 'numeric' }).format(d); };
  const params = new URLSearchParams(location.search);
  const requested = normalizeVersion(params.get('version') || params.get('tag') || '');
  const api = (path) => fetch(path, { headers: { accept: 'application/json' } }).then((r) => { if (!r.ok) throw new Error('request failed'); return r.json(); });

  const render = (payload) => {
    const releases = Array.isArray(payload.releases) ? payload.releases : [];
    const latest = releases.find((item) => !item.prerelease && item.installer) || releases.find((item) => !item.prerelease) || releases[0];
    const selected = releases.find((item) => normalizeVersion(item.version) === requested || normalizeVersion(item.tag) === requested);
    const release = selected || latest;
    if (!release) { root.innerHTML = '<div class="release-empty"><p class="eyebrow">RELEASE ARCHIVE</p><h1>No published release yet.</h1><p>Published release details will appear here when a build is available.</p><a class="button button-primary" href="/">Return home</a></div>'; return; }

    const releaseVersion = normalizeVersion(release.version || release.tag);
    const latestVersion = normalizeVersion(latest && (latest.version || latest.tag));
    const version = `v${escapeHtml(releaseVersion)}`;
    const latestHref = `/release?version=${encodeURIComponent((latest && (latest.version || latest.tag)) || '')}`;
    const isCurrent = release === latest;
    const isPrerelease = Boolean(release.prerelease);
    const notice = isPrerelease
      ? `<aside class="release-archive-notice release-prerelease-notice" role="note"><span class="release-archive-icon" aria-hidden="true">!</span><div><strong>Pre-release build</strong><p>This build may be incomplete or unstable. For regular use, choose the newest stable SYNTHNET release: <a href="${latestHref}">v${escapeHtml(latestVersion)}</a>.</p></div></aside>`
      : !isCurrent
        ? `<aside class="release-archive-notice" role="note"><span class="release-archive-icon" aria-hidden="true">!</span><div><strong>Archived release — no longer maintained</strong><p>This version is no longer maintained by SYNTHNET and may be unsafe or miss important security fixes. Always choose the newest stable release: <a href="${latestHref}">v${escapeHtml(latestVersion)}</a>.</p></div></aside>`
        : '';
    const windows10Icon = '<svg class="windows-10-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.4 5.2 10.8 4v7.1H2.4zm9.7-1.4L21.6 2.4v8.7h-9.5zM2.4 12.3h8.4v7.2l-8.4-1.2zm9.7 0h9.5v8.7l-9.5-1.3z"></path></svg>';
    const windows11Icon = '<svg class="windows-11-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="2.5" y="2.5" width="8.7" height="8.7" rx="1.2"></rect><rect x="12.8" y="2.5" width="8.7" height="8.7" rx="1.2"></rect><rect x="2.5" y="12.8" width="8.7" height="8.7" rx="1.2"></rect><rect x="12.8" y="12.8" width="8.7" height="8.7" rx="1.2"></rect></svg>';
    const platformBadges = `<div class="release-platform-badges" role="group" aria-label="Supported platform: Windows 10 and Windows 11, x64"><span class="release-platform-badge">${windows10Icon}<span>Windows 10</span></span><span class="release-platform-badge">${windows11Icon}<span>Windows 11</span></span><span class="release-platform-arch">x64</span></div>`;
    const index = releases.indexOf(release);
    const previous = index >= 0 ? releases.slice(index + 1) : [];
    const latestLabel = isCurrent ? '<span class="release-state-label is-current">LATEST STABLE</span>' : '';
    root.innerHTML = `${notice}<div class="release-detail-head"><div><p class="eyebrow">SYNTHNET RELEASE</p><h1>${version}<br><em>${escapeHtml(release.name || 'Desktop release')}</em></h1><p class="release-meta">Published ${escapeHtml(date(release.publishedAt))}</p>${latestLabel}${platformBadges}</div><div class="release-detail-actions"><a class="button button-primary" href="/api/download?version=${encodeURIComponent(release.version || release.tag || '')}">Download this release ↗</a><a class="text-link" href="/#history">Back to all releases ↓</a></div></div><article class="release-notes"><p class="eyebrow">WHAT'S INCLUDED</p><div class="release-notes-copy"><p>${safeMarkdown(release.notes || 'Release notes were not provided.')}</p></div></article>${previous.length ? `<section class="release-earlier"><p class="eyebrow">EARLIER RELEASES</p><h2>See what came before.</h2><div class="release-mini-list">${previous.map((item) => `<a class="release-mini" href="/release?version=${encodeURIComponent(item.version || item.tag || '')}"><span><strong>v${escapeHtml(normalizeVersion(item.version || item.tag))}</strong><small>${escapeHtml(item.name || 'SYNTHNET release')}</small></span><span>View details ↗</span></a>`).join('')}</div></section>` : ''}`;
  };

  api('/api/releases').then(render).catch(() => { root.innerHTML = '<div class="release-empty"><p class="eyebrow">RELEASE ARCHIVE</p><h1>Release details are temporarily unavailable.</h1><p>Return to the website and try again shortly.</p><a class="button button-primary" href="/">Return home</a></div>'; });
  const year = document.querySelector('#year'); if (year) year.textContent = String(new Date().getFullYear());
}());
