'use strict';

function config() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  let secure = false;
  try { secure = new URL(url).protocol === 'https:'; } catch {}
  return { url: secure ? url : '', anonKey, serviceKey };
}

function ready({ service = false } = {}) {
  const c = config();
  return !!(c.url && c.anonKey && (!service || c.serviceKey));
}

async function call(path, { method = 'GET', body, accessToken = '', service = false, prefer = '' } = {}) {
  const c = config();
  if (!c.url || !c.anonKey || (service && !c.serviceKey)) return { ok: false, status: 503, data: null };
  const key = service ? c.serviceKey : c.anonKey;
  const headers = { apikey: key, Authorization: `Bearer ${service ? key : (accessToken || key)}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  let response;
  try {
    response = await fetch(`${c.url}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    return { ok: false, status: 502, data: null };
  }
  let data = null;
  try { data = await response.json(); } catch {}
  return { ok: response.ok, status: response.status, data };
}

async function verifyUser(accessToken) {
  if (!accessToken || !ready()) return null;
  const r = await call('/auth/v1/user', { accessToken });
  if (!r.ok || !r.data || typeof r.data.id !== 'string') return null;
  return { id: r.data.id, email: typeof r.data.email === 'string' ? r.data.email : '' };
}

module.exports = { config, ready, call, verifyUser };
