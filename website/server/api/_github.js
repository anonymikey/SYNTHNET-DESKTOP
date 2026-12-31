'use strict';

const DEFAULT_API_BASE = 'https://api.github.com';
const CACHE_TTL = 120000;
const STALE_TTL = 6 * 60 * 60 * 1000;
const cache = new Map();

function repository() {
  const raw = String(process.env.GITHUB_REPO || '').trim();
  const owner = String(process.env.GITHUB_OWNER || '').trim();
  if (raw) {
    const value = raw.replace(/\.git$/, '').replace(/\/$/, '');
    const match = value.match(/github\.com[/:]([^/]+)\/([^/]+)$/i) || value.match(/^([^/]+)\/([^/]+)$/);
    if (match) return { owner: match[1], repo: match[2] };
  }
  if (owner && raw) return { owner, repo: raw };
  throw Object.assign(new Error('Release repository is not configured'), { code: 'not_configured' });
}
function apiBase() { return (process.env.GITHUB_API_BASE || DEFAULT_API_BASE).replace(/\/$/, ''); }
function requestHeaders() { const h = { accept: 'application/vnd.github+json', 'user-agent': 'synthnet-website/1.0', 'x-github-api-version': '2022-11-28' }; if (process.env.GITHUB_TOKEN) h.authorization = `Bearer ${process.env.GITHUB_TOKEN}`; return h; }
async function fetchJson(url) { const r = await fetch(url, { headers: requestHeaders() }); if (!r.ok) { const code = r.status === 401 || r.status === 403 ? (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0' ? 'rate_limited' : 'bad_token') : r.status === 404 ? 'not_found' : 'upstream'; throw Object.assign(new Error(`GitHub request failed (${r.status})`), { code }); } return r.json(); }
const SENSITIVE_NOTE_PATTERNS = [/(?:^|[^a-z])\.env\b/i, /\bprocess\.env\b/i, /\b(?:env|environment)\s+variables?\b/i, /\b(?:GITHUB|VERCEL|SUPABASE|RESEND|STATUS_INCIDENTS|OPERATOR_ADMIN|SYNTHNET_UI|NEXT_PUBLIC|SITE_URL|SMTP)_[A-Z0-9_]+\b/, /\b(?:SITE_URL|GITHUB_TOKEN|GITHUB_REPO|GITHUB_OWNER|GITHUB_API_BASE|OPERATOR_ADMIN_EMAILS|SYNTHNET_UI_UPDATES|RESEND_API_KEY|RESEND_FROM_EMAIL|RESEND_SEGMENT_ID|STATUS_INCIDENTS_JSON)\b/, /\b(?:vercel|supabase|resend)\b/i, /[A-Z][A-Z0-9_]{3,}\s*=\s*[^\s]+/, /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|re_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/, /\bBearer\s+[A-Za-z0-9._-]{10,}/i];
function publicNotes(value) {
  const text = String(value || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\bSHA-256:\s*[a-f0-9]{64}\b/gi, '');
  const kept = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) { kept.push(''); continue; }
    const sentences = line.split(/(?<=[.!?])\s+/).filter((part) => !SENSITIVE_NOTE_PATTERNS.some((pattern) => pattern.test(part)));
    const cleaned = sentences.join(' ').trim();
    if (cleaned) kept.push(cleaned);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
function parseNotes(body) { const marker = body.match(/<!--\s*sha256:([a-f0-9]{64})\s*-->/i); const notes = publicNotes(body.replace(/<!--\s*sha256:[^>]+-->/gi, '').replace(/\n?SHA-256:\s*[a-f0-9]{64}\s*$/i, '').trim()); return { notes, sha256: marker ? marker[1].toLowerCase() : null }; }
function normalizeAsset(asset, owner, repo) { return { name: String(asset.name || 'download'), size: Number.isFinite(asset.size) ? asset.size : null, downloadUrl: typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '', apiUrl: `${apiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/assets/${asset.id}`, downloadCount: Number(asset.download_count || 0), contentType: String(asset.content_type || '') }; }
function normalizeRelease(release, owner, repo) { const tag = String(release.tag_name || '').trim(); const parsed = parseNotes(String(release.body || '')); const assets = Array.isArray(release.assets) ? release.assets.map((a) => normalizeAsset(a, owner, repo)) : []; const installer = assets.find((a) => /^SYNTHNET-Setup-[^/]+\.exe$/i.test(a.name) && !/uninstaller/i.test(a.name)) || assets.find((a) => /\.exe$/i.test(a.name) && !/uninstaller/i.test(a.name)); return { version: tag.replace(/^v/i, ''), tag, name: String(release.name || tag), publishedAt: release.published_at || release.created_at || null, prerelease: Boolean(release.prerelease), notes: parsed.notes, sha256: parsed.sha256, releaseUrl: String(release.html_url || ''), assets, installer: installer ? { name: installer.name, size: installer.size, downloads: installer.downloadCount, downloadUrl: installer.downloadUrl, apiUrl: installer.apiUrl } : null }; }
const MOBILE_TAG = /^(?:synthnetgo-v|android-v|mobile-v)/i;
function isDesktopRelease(release) { if (!release || release.draft) return false; const tag = String(release.tag_name || '').trim(); if (MOBILE_TAG.test(tag)) return false; const assets = Array.isArray(release.assets) ? release.assets : []; const hasApk = assets.some((a) => /\.apk$/i.test(String(a && a.name || ''))); const hasExe = assets.some((a) => /\.exe$/i.test(String(a && a.name || '')) && !/uninstaller/i.test(String(a.name || ''))); return !hasApk || hasExe; }
async function listReleases() { const { owner, repo } = repository(); const key = `releases:${owner}/${repo}`; const now = Date.now(); const current = cache.get(key); if (current && now - current.updatedAt < CACHE_TTL) return { data: current.data, stale: false }; try { const payload = await fetchJson(`${apiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=30`); const data = payload.filter(isDesktopRelease).map((x) => normalizeRelease(x, owner, repo)).sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0)); cache.set(key, { data, updatedAt: now }); return { data, stale: false }; } catch (error) { if (current && now - current.updatedAt < STALE_TTL) return { data: current.data, stale: true, error }; throw error; } }
function latest(data) { return data.find((r) => !r.prerelease && r.installer) || null; }
function clearCache() { cache.clear(); }
module.exports = { repository, fetchJson, normalizeRelease, isDesktopRelease, listReleases, latest, clearCache, publicNotes, _cache: cache };
