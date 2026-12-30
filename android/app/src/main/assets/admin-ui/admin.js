(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SESSION_KEY = 'synthnetAdminSession';
  const readSession = () => { try { return localStorage.getItem(SESSION_KEY) || sessionStorage.getItem('synthnetAdmin') || ''; } catch { return sessionStorage.getItem('synthnetAdmin') || ''; } };
  const saveSession = (t) => { try { localStorage.setItem(SESSION_KEY, t); } catch {} try { sessionStorage.removeItem('synthnetAdmin'); } catch {} };
  const clearSession = () => { try { localStorage.removeItem(SESSION_KEY); } catch {} try { sessionStorage.removeItem('synthnetAdmin'); } catch {} };
  (() => { const m = /[#&]t=([^&]+)/.exec(location.hash); if (m) { saveSession(decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname + location.search); } })();
  let token = readSession();
  let timers = [];
  let setupMode = false;

  async function api(path, opts = {}) {
    const r = await fetch('/api/admin' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const response = await r.text();
    let d;
    try { d = response ? JSON.parse(response) : {}; }
    catch { d = { error: response }; }
    if (r.status === 401) { lock(d.error); throw new Error(d.error || 'Unauthorized'); }
    if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
    return d;
  }

  const SynthAdmin = window.SynthAdmin = { api: (...a) => api(...a), $, el, badge: (...a) => badge(...a), toast: (m) => toast(m), copy: (t) => copyText(t), say: (...a) => say2(...a), onStart: [], onLock: [] };
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 4000); }
  async function copyText(text) {
    try {
      const n = window.SynthNative;
      if (n && n.copyToClipboard && n.copyToClipboard(String(text))) return true;
    } catch {}
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch { return false; }
  }
  function lock(msg) {
    token = ''; clearSession(); timers.forEach(clearInterval); timers = [];
    SynthAdmin.onLock.forEach((fn) => { try { fn(); } catch {} });
    refreshGate(msg || '');
  }
  const dur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + 'd ' : '') + h + 'h ' + m + 'm'; };
  const badge = (text, color) => el('span', `rounded-full px-2 py-0.5 text-xs font-semibold ${color}`, text);

  /* ---------- Clients ---------- */
  async function loadClients() {
    const { clients, now, gate, outage } = await api('/clients');
    showGate(gate);
    showOutage(outage);
    const body = $('clients'); body.replaceChildren();
    $('noClients').classList.toggle('hidden', clients.length > 0);
    $('statAuth').textContent = clients.filter((c) => c.authenticated).length;
    $('statSeen').textContent = clients.filter((c) => !c.authenticated).length;
    clients.forEach((c) => {
      const tr = el('tr', 'border-t border-slate-800');
      const ipCell = el('td', 'py-2 pr-3 font-mono', c.ip);
      if (c.tv) { const t = el('span', 'ml-2 rounded bg-violet-500/20 px-1.5 py-0.5 font-sans text-[10px] font-bold text-violet-200', '📺 ' + (c.label || 'TV')); t.title = 'Connected by MAC address (no sign-in page needed)'; ipCell.append(t); }
      tr.append(ipCell, el('td', 'pr-3 font-mono text-xs text-slate-400', c.mac || '–'));
      const st = el('td', 'pr-3'); st.append(c.authenticated ? badge('Authenticated', 'bg-emerald-500/20 text-emerald-300') : badge('Not logged in', 'bg-amber-500/20 text-amber-300'));
      tr.append(st, el('td', 'pr-3 font-mono text-xs', c.code || '–'), el('td', 'pr-3', c.authenticated ? dur(c.expiresAt - now) : '–'));
      const act = el('td', 'py-1 text-right whitespace-nowrap');
      if (c.authenticated) {
        const a = el('button', 'rounded-lg bg-slate-700 px-2 py-1 text-xs mr-1', 'Revoke');
        const b = el('button', 'rounded-lg bg-rose-600 px-2 py-1 text-xs', 'Revoke + ban code');
        a.onclick = () => revoke(c.ip, false); b.onclick = () => { if (confirm(`Permanently disable ${c.code}?`)) revoke(c.ip, true); };
        act.append(a, b);
      } else {
        const award = el('button', 'rounded-lg bg-amber-400 text-slate-950 px-2 py-1 text-xs font-semibold', 'Award');
        award.onclick = () => {
          $('awardTarget').value = c.ip;
          $('awardType').value = 'mobile';
          document.querySelector('#awardTarget').closest('section').scrollIntoView({ behavior: 'smooth', block: 'center' });
          $('awardTarget').focus();
        };
        act.append(award);
      }
      tr.append(act); body.append(tr);
    });
  }
  function showOutage(outage) {
    if (!outage) return;
    const active = !!outage.active;
    $('outageState').textContent = active
      ? `Outage in progress since ${new Date(outage.startedAt).toLocaleString()}. Active package timers are paused.`
      : 'No outage is currently being tracked.';
    $('outageStartBtn').classList.toggle('hidden', active);
    $('outageResolveBtn').classList.toggle('hidden', !active);
  }
  async function setOutage(action) {
    const prompt = action === 'start'
      ? 'Record the start of a service outage? Active package timers will be paused.'
      : 'Mark service restored? The affected packages will be credited for the outage time.';
    if (!confirm(prompt)) return;
    const button = action === 'start' ? $('outageStartBtn') : $('outageResolveBtn');
    button.disabled = true; $('outageMsg').textContent = 'Updating outage status…';
    try {
      const d = await api('/outage', { method: 'POST', body: { action, notify: $('outageSms').checked } });
      showOutage(d);
      const smsNote = d.sms && d.sms.queued ? ` SMS queued for ${d.sms.queued} customer(s).` : '';
      $('outageMsg').textContent = (action === 'resolve'
        ? `Restored. ${dur(d.durationMs)} credited across ${d.packagesCredited} package(s).`
        : 'Outage recorded. Active package clocks are paused.') + smsNote;
      await loadClients(); await loadVouchers();
    } catch (e) {
      $('outageMsg').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  }
  $('outageStartBtn').onclick = () => setOutage('start');
  $('outageResolveBtn').onclick = () => setOutage('resolve');
  async function revoke(ip, banVoucher) {
    try { await api('/revoke', { method: 'POST', body: { ip, banVoucher } }); toast(`Revoked ${ip}`); loadClients(); loadVouchers(); }
    catch (e) { toast(e.message); }
  }

  /* ---------- Vouchers ---------- */
  async function loadTiers() {
    const c = await (await fetch('/api/config')).json();
    const opts = () => c.tiers.map((t) => { const o = el('option', null, `${t.name} – KSH ${t.priceKsh}`); o.value = t.id; return o; });
    $('vTier').replaceChildren(...opts());
    $('awardTier').replaceChildren(...opts());
  }
  async function loadVouchers() {
    const { vouchers } = await api('/vouchers');
    const colors = { unused: 'bg-sky-500/20 text-sky-300', active: 'bg-emerald-500/20 text-emerald-300', expired: 'bg-slate-600/40 text-slate-300', disabled: 'bg-rose-500/20 text-rose-300' };
    const devLabel = { mobile: 'Phone', other: 'TV/laptop', primary: 'Existing device' };
    $('vList').replaceChildren(...vouchers.map((v) => {
      const tr = el('tr', 'border-t border-slate-800');
      tr.title = [v.phone && `Phone: ${v.phone}`, v.note && `Note: ${v.note}`].filter(Boolean).join(' | ');
      const st = el('td', 'pr-3'); st.append(badge(v.status, colors[v.status] || ''));
      if (v.awarded) st.append(' ', badge('awarded', 'bg-amber-500/20 text-amber-300'));
      const codeCell = el('td', 'py-1.5 pr-3 font-mono text-xs', v.code);
      tr.append(codeCell, el('td', 'pr-3', v.tier || '–'), st,
        el('td', 'pr-3 text-xs text-slate-400', v.devices && v.devices.length ? v.devices.map((d) => devLabel[d] || d).join(' + ') : '–'),
        el('td', 'text-xs text-slate-400', v.expiresAt ? new Date(v.expiresAt).toLocaleString() : '–'));
      return tr;
    }));
  }
  $('vBtn').onclick = async () => {
    $('vBtn').disabled = true;
    try {
      const d = await api('/vouchers', { method: 'POST', body: { tier: $('vTier').value, count: +$('vCount').value, phone: $('vPhone').value.trim() } });
      $('vText').value = d.codes.join('\n'); $('vOut').classList.remove('hidden'); toast(`Saved ${d.codes.length} voucher(s)` + (d.smsQueued ? ' and queued the SMS' : '')); if (d.smsQueued) $('vPhone').value = ''; loadVouchers();
    } catch (e) { toast(e.message); } finally { $('vBtn').disabled = false; }
  };
  $('vCopy').onclick = async () => { const ok = await copyText($('vText').value); if (ok) toast('Copied'); else { $('vText').select(); toast('Select the codes and copy them.'); } };

  $('awardBtn').onclick = async () => {
    const target = $('awardTarget').value.trim();
    if (!target) return say2('awardMsg', 'Enter a device IP or phone number.', false);
    $('awardBtn').disabled = true; say2('awardMsg', 'Awarding…', true);
    try {
      const d = await api('/award', { method: 'POST', body: { tier: $('awardTier').value, target, deviceType: $('awardType').value, note: $('awardNote').value.trim() } });
      say2('awardMsg', d.activated ? `Awarded and activated now: ${d.code}` : d.smsQueued ? `Awarded: ${d.code} — the code was sent to them by SMS.` : `Awarded: ${d.code} — share the code with a phone; a laptop/TV companion can use Reconnect with the M-Pesa number.`, true);
      $('awardTarget').value = ''; $('awardNote').value = ''; loadVouchers(); loadClients();
    } catch (e) { say2('awardMsg', e.message, false); } finally { $('awardBtn').disabled = false; }
  };
  function say2(id, text, ok) { const m = $(id); m.textContent = text; m.className = 'text-sm min-h-[1.25rem] ' + (ok ? 'text-emerald-400' : 'text-rose-400'); }

  /* ---------- Festive operator messages ---------- */
  const festiveTemplates = {
    christmas: 'Merry Christmas from {brand}! This season, stay close to the people who matter. Connect to our Wi-Fi and choose a package that suits you. Support: {support}',
    newyear: 'Happy New Year from {brand}! Share every moment with the people you love. Stay connected on our Wi-Fi—choose a package to get started. Support: {support}',
    offer: 'Festive connection offer from {brand}: [add your offer, price and end date]. Keep your loved ones connected this season. Join our Wi-Fi and choose your package. Support: {support}'
  };
  const festiveInput = $('festiveMessage');
  if (festiveInput && $('festiveTemplate')) {
    festiveInput.value = festiveTemplates[$('festiveTemplate').value] || festiveTemplates.christmas;
    $('festiveTemplate').addEventListener('change', () => { festiveInput.value = festiveTemplates[$('festiveTemplate').value] || festiveTemplates.christmas; });
    $('festiveCopy').onclick = async () => {
      const status = $('festiveMessageStatus');
      try {
        if (!(await copyText(festiveInput.value))) throw new Error('copy_unavailable');
        status.textContent = 'Copied. Personalize it for your poster or message.';
      } catch { status.textContent = 'Copy was not available. Select the text and copy it manually.'; }
    };
    $('festiveUseSms').onclick = () => {
      const composer = $('bcMessage'); composer.value = festiveInput.value;
      composer.dispatchEvent(new Event('input', { bubbles: true })); composer.dispatchEvent(new Event('change', { bubbles: true }));
      $('smsBroadcast').open = true; $('festiveMessageStatus').textContent = 'Added to the SMS composer. Review the message and recipient list before sending.';
      $('smsSection').scrollIntoView({ behavior: 'smooth', block: 'start' }); composer.focus();
    };
  }

  /* ---------- Gate + payments ---------- */
  function showGate(g) {
    const s = $('statGate'), r = $('gateReason');
    if (!g) return;
    const on = !!(g.active && g.enforced !== false);
    s.textContent = on ? 'ON' : 'OFF';
    s.className = 'text-2xl font-extrabold ' + (on ? 'text-emerald-400' : 'text-rose-400');
    if (on) r.classList.add('hidden');
    else { r.textContent = 'Payment gate is OFF. ' + (g.reason || ''); r.classList.remove('hidden'); }
  }
  async function loadPayments() {
    const { enabled, payments } = await api('/payments');
    $('payState').textContent = enabled ? '(Courtney Tech STK enabled)' : '(not configured: portal shows manual instructions)';
    const colors = { success: 'bg-emerald-500/20 text-emerald-300', pending: 'bg-amber-500/20 text-amber-300', failed: 'bg-rose-500/20 text-rose-300', timeout: 'bg-slate-600/40 text-slate-300' };
    $('payList').replaceChildren(...payments.map((p) => {
      const tr = el('tr', 'border-t border-slate-800'); tr.title = [p.ref, p.receipt, p.message].filter(Boolean).join(' | '); const st = el('td'); st.append(badge(p.status, colors[p.status] || 'bg-slate-600/40 text-slate-300'));
      tr.append(el('td', 'py-1.5 pr-3 text-xs text-slate-400', new Date(p.createdAt).toLocaleString()), el('td', 'pr-3 font-mono text-xs', p.phone), el('td', 'pr-3', p.tier), el('td', 'pr-3', String(p.amount)), st);
      return tr;
    }));
  }

  /* ---------- Portal content & prices ---------- */
  function fileToDataUrl(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }

  function tierRow(t) {
    const row = el('div', 'grid grid-cols-12 gap-1.5 items-center');
    const idIn = el('input', 'col-span-5 sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono');
    idIn.value = t.id || ''; idIn.placeholder = 'ID'; idIn.title = 'Package ID'; idIn.maxLength = 32;
    if (t.id) { idIn.readOnly = true; idIn.className += ' opacity-60'; }
    const nameIn = el('input', 'col-span-7 sm:col-span-4 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); nameIn.value = t.name || ''; nameIn.placeholder = 'Name'; nameIn.title = 'Package name'; nameIn.maxLength = 60;
    const priceIn = el('input', 'col-span-4 sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); priceIn.type = 'number'; priceIn.min = '1'; priceIn.step = '1'; priceIn.inputMode = 'numeric'; priceIn.value = t.priceKsh ?? ''; priceIn.placeholder = 'KSh'; priceIn.title = 'Price in KSh (whole number)'; priceIn.setAttribute('aria-label', 'Price in KSh');
    const minsIn = el('input', 'col-span-4 sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); minsIn.type = 'number'; minsIn.min = '1'; minsIn.step = '1'; minsIn.inputMode = 'numeric'; minsIn.value = t.minutes ?? ''; minsIn.placeholder = 'Minutes'; minsIn.title = 'Duration in minutes (whole number)'; minsIn.setAttribute('aria-label', 'Duration in minutes');
    const delBtn = el('button', 'col-span-4 sm:col-span-2 rounded-lg bg-rose-600/80 text-xs py-1.5', '✕'); delBtn.title = 'Remove package'; delBtn.setAttribute('aria-label', 'Remove package');
    row.append(idIn, nameIn, priceIn, minsIn, delBtn);
    const row2 = el('div', 'grid grid-cols-12 gap-1.5 items-center -mt-1');
    const noteIn = el('input', 'col-span-8 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); noteIn.value = t.note || ''; noteIn.placeholder = 'Note (e.g. Unlimited data)'; noteIn.title = 'Package note'; noteIn.maxLength = 60;
    const badgeIn = el('input', 'col-span-4 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); badgeIn.value = t.badge || ''; badgeIn.placeholder = 'Badge'; badgeIn.title = 'Badge (e.g. Standard)'; badgeIn.maxLength = 20;
    row2.append(noteIn, badgeIn);
    row._get = () => {
      const out = { id: idIn.value.trim(), name: nameIn.value.trim(), priceKsh: +priceIn.value, minutes: +minsIn.value, note: noteIn.value.trim(), badge: badgeIn.value.trim() };
      if (t.dataCapGB != null) out.dataCapGB = t.dataCapGB;
      return out;
    };
    const wrap = el('div', 'space-y-1 pb-2 border-b border-slate-800/60'); wrap.append(row, row2); wrap._get = row._get; wrap._del = delBtn;
    delBtn.onclick = () => wrap.remove();
    return wrap;
  }
  $('tierAddBtn').onclick = () => $('tierRows').append(tierRow({}));
  $('tiersSaveBtn').onclick = async () => {
    const tiers = [...$('tierRows').children].map((r) => r._get());
    $('tiersSaveBtn').disabled = true;
    try { await api('/portal', { method: 'POST', body: { tiers } }); say2('tiersMsg', 'Saved.', true); loadTiers(); }
    catch (e) { say2('tiersMsg', e.message, false); } finally { $('tiersSaveBtn').disabled = false; }
  };

  $('brandSaveBtn').onclick = async () => {
    try { await api('/portal', { method: 'POST', body: { brand: { name: $('brandName').value.trim(), tagline: $('brandTagline').value.trim() } } }); say2('brandMsg', 'Saved.', true); }
    catch (e) { say2('brandMsg', e.message, false); }
  };
  $('paySaveBtn').onclick = async () => {
    try {
      await api('/portal', { method: 'POST', body: { payment: {
        method: $('payMethodIn').value.trim(), till: $('payTillIn').value.trim(), accountName: $('payNameIn').value.trim(),
        supportPhone: $('paySupportIn').value.trim(), instructions: $('payInstrIn').value.split('\n').map((s) => s.trim()).filter(Boolean)
      } } });
      say2('payEditMsg', 'Saved.', true);
    } catch (e) { say2('payEditMsg', e.message, false); }
  };

  $('logoFile').onchange = async () => {
    const f = $('logoFile').files[0]; if (!f) return;
    try {
      const d = await api('/logo', { method: 'POST', body: { dataUrl: await fileToDataUrl(f) } });
      $('curLogo').src = d.logoUrl + '&r=' + Date.now(); $('curLogo').classList.remove('hidden'); $('curLogoBadge').classList.add('hidden');
      toast('Logo updated');
    } catch (e) { toast(e.message); } finally { $('logoFile').value = ''; }
  };
  $('logoClearBtn').onclick = async () => {
    try { await api('/logo/clear', { method: 'POST' }); $('curLogo').classList.add('hidden'); $('curLogoBadge').classList.remove('hidden'); toast('Logo removed'); }
    catch (e) { toast(e.message); }
  };

  async function loadPortalContent() {
    const { portal: p } = await api('/portal');
    $('brandName').value = p.brand.name || ''; $('brandTagline').value = p.brand.tagline || '';
    if (p.brand.logoUrl) { $('curLogo').src = p.brand.logoUrl; $('curLogo').classList.remove('hidden'); $('curLogoBadge').classList.add('hidden'); }
    $('payMethodIn').value = p.payment.method || ''; $('payTillIn').value = p.payment.till || '';
    $('payNameIn').value = p.payment.accountName || ''; $('paySupportIn').value = p.payment.supportPhone || '';
    $('payInstrIn').value = (p.payment.instructions || []).join('\n');
    $('tierRows').replaceChildren(...p.tiers.map(tierRow));
  }

  /* ---------- Portal theme ---------- */
  function fillTemplateSelect(select, templates, selected) {
    select.replaceChildren();
    let curGroup = null, groupEl = null;
    for (const t of templates) {
      if (t.group !== curGroup) { curGroup = t.group; groupEl = el('optgroup'); groupEl.label = t.group; select.append(groupEl); }
      const o = el('option', null, t.name); o.value = t.id; groupEl.append(o);
    }
    select.value = selected;
  }
  const DOW = [['sunday', 'Sun'], ['monday', 'Mon'], ['tuesday', 'Tue'], ['wednesday', 'Wed'], ['thursday', 'Thu'], ['friday', 'Fri'], ['saturday', 'Sat']];
  function holidayRow(h, templates) {
    const row = el('div', 'grid grid-cols-6 gap-1.5 items-center');
    const dateIn = el('input', 'rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono'); dateIn.placeholder = 'MM-DD'; dateIn.value = h.date || '';
    const nameIn = el('input', 'col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); nameIn.placeholder = 'Name'; nameIn.value = h.name || '';
    const tmplSel = el('select', 'col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs');
    fillTemplateSelect(tmplSel, templates, h.template || 'default');
    const delBtn = el('button', 'rounded-lg bg-rose-600/80 text-xs py-1.5', '✕');
    row.append(dateIn, nameIn, tmplSel, delBtn);
    row._get = () => ({ date: dateIn.value.trim(), name: nameIn.value.trim(), template: tmplSel.value });
    delBtn.onclick = () => row.remove();
    return row;
  }
  function toggleThemeMode() {
    const auto = $('themeModeAuto').checked;
    $('manualThemeRow').classList.toggle('hidden', auto);
    $('autoThemeRows').classList.toggle('hidden', !auto);
  }
  $('themeModeManual').onchange = toggleThemeMode; $('themeModeAuto').onchange = toggleThemeMode;

  let themeTemplates = [];
  async function loadTheme() {
    const { theme, resolved, templates } = await api('/theme');
    themeTemplates = templates;
    (theme.mode === 'auto' ? $('themeModeAuto') : $('themeModeManual')).checked = true;
    toggleThemeMode();
    fillTemplateSelect($('manualTemplate'), templates, theme.manualTemplate || 'default');
    $('animToggle').checked = theme.animations !== false;
    $('weekdayGrid').replaceChildren(...DOW.map(([key, label]) => {
      const wrap = el('div'); wrap.append(el('label', 'text-[11px] text-slate-500 block mb-0.5', label));
      const sel = el('select', 'w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs');
      fillTemplateSelect(sel, templates, (theme.weekday || {})[key] || 'default'); sel.dataset.day = key;
      wrap.append(sel); return wrap;
    }));
    $('holidayRows').replaceChildren(...(theme.holidays || []).map((h) => holidayRow(h, templates)));
    if (resolved.customBackground) { $('curBg').src = resolved.backgroundUrl; $('curBg').classList.remove('hidden'); } else $('curBg').classList.add('hidden');
  }
  $('holidayAddBtn').onclick = () => $('holidayRows').append(holidayRow({}, themeTemplates));
  $('themeSaveBtn').onclick = async () => {
    const mode = $('themeModeAuto').checked ? 'auto' : 'manual';
    const body = { mode, animations: $('animToggle').checked };
    if (mode === 'manual') body.manualTemplate = $('manualTemplate').value;
    else {
      body.weekday = {}; [...$('weekdayGrid').querySelectorAll('select')].forEach((s) => { body.weekday[s.dataset.day] = s.value; });
      body.holidays = [...$('holidayRows').children].map((r) => r._get());
    }
    $('themeSaveBtn').disabled = true;
    try { await api('/theme', { method: 'POST', body }); say2('themeMsg', 'Saved — the portal updates immediately.', true); }
    catch (e) { say2('themeMsg', e.message, false); } finally { $('themeSaveBtn').disabled = false; }
  };
  $('bgFile').onchange = async () => {
    const f = $('bgFile').files[0]; if (!f) return;
    say2('bgMsg', 'Uploading…', true);
    try {
      const d = await api('/theme/background', { method: 'POST', body: { dataUrl: await fileToDataUrl(f) } });
      $('curBg').src = d.resolved.backgroundUrl; $('curBg').classList.remove('hidden'); say2('bgMsg', 'Saved — this photo now overrides every template.', true);
    } catch (e) { say2('bgMsg', e.message, false); } finally { $('bgFile').value = ''; }
  };
  $('bgClearBtn').onclick = async () => {
    try { await api('/theme/background/clear', { method: 'POST' }); $('curBg').classList.add('hidden'); say2('bgMsg', 'Removed — templates apply again.', true); }
    catch (e) { say2('bgMsg', e.message, false); }
  };

  $('payTest').onclick = async () => {
    const o = $('payTestOut'); o.classList.remove('hidden'); o.textContent = 'Contacting Courtney Tech…';
    try { const { accounts } = await api('/pay/accounts'); o.textContent = accounts.length ? 'Connected. Your payment_account_id → ' + accounts.map((a) => `${a.id} (${a.type}${a.name ? ', ' + a.name : ''}${a.primary ? ', primary' : ''})`).join(' · ') + '  — put that number in COURTNEYTECH_ACCOUNT_ID' : 'Connected, but no payment accounts found.'; }
    catch (e) { o.textContent = '⚠ ' + e.message; }
  };

  $('courtneyCredentialsForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('courtneyCredentialsSave'), message = $('courtneyCredentialsMsg');
    button.disabled = true; message.className = 'min-h-[1.25rem] text-xs text-slate-400'; message.textContent = 'Saving locally…';
    try {
      const result = await api('/pay/credentials', { method: 'POST', body: { apiKey: $('courtneyApiKey').value, apiSecret: $('courtneyApiSecret').value, accountId: $('courtneyAccountId').value } });
      $('courtneyApiKey').value = ''; $('courtneyApiSecret').value = '';
      message.className = 'min-h-[1.25rem] text-xs text-emerald-300'; message.textContent = result.message || 'Saved locally. Test the connection below.';
      await loadPayments();
    } catch (e) { message.className = 'min-h-[1.25rem] text-xs text-rose-300'; message.textContent = e.message; }
    finally { button.disabled = false; }
  });

  $('adminTokenForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = $('currentAdminToken').value;
    const next = $('newAdminToken').value;
    const confirmation = $('confirmAdminToken').value;
    const message = $('adminTokenMsg');
    if (next !== confirmation) {
      message.className = 'text-sm min-h-[1.25rem] text-rose-400';
      message.textContent = 'The new passwords do not match.';
      return;
    }
    const button = $('adminTokenSaveBtn');
    button.disabled = true;
    message.className = 'text-sm min-h-[1.25rem] text-slate-400';
    message.textContent = 'Saving…';
    try {
      await api('/security/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      $('currentAdminToken').value = '';
      $('newAdminToken').value = '';
      $('confirmAdminToken').value = '';
      message.className = 'text-sm min-h-[1.25rem] text-emerald-400';
      message.textContent = 'Admin password changed and saved.';
    } catch (e) {
      message.className = 'text-sm min-h-[1.25rem] text-rose-400';
      message.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  });

  /* ---------- Recovery code regeneration ---------- */
  (function initRecoveryRegenerate() {
    const button = $('recoveryRegenerateBtn');
    if (!button) return;
    button.addEventListener('click', async () => {
      const message = $('recoveryRegenerateMsg');
      button.disabled = true;
      message.className = 'text-sm min-h-[1.25rem] text-slate-400';
      message.textContent = 'Generating…';
      try {
        const d = await api('/security/recovery/regenerate', { method: 'POST', body: {} });
        $('recoveryRegeneratedCode').textContent = d.recoveryCode;
        $('recoveryRegeneratedBox').classList.remove('hidden');
        message.className = 'text-sm min-h-[1.25rem] text-emerald-400';
        message.textContent = 'New recovery code created. Save it now.';
        $('recoveryRegeneratedCopy').onclick = async () => {
          const ok = await copyText(d.recoveryCode);
          message.textContent = ok ? 'Recovery code copied.' : 'Select the code and copy it.';
        };
      } catch (e) {
        message.className = 'text-sm min-h-[1.25rem] text-rose-400';
        message.textContent = e.message || 'Could not generate.';
      } finally {
        button.disabled = false;
      }
    });
  })();

  /* ---------- Mobile app mode ---------- */
  document.body.classList.add('synth-mobile-app');

  /* ---------- Mobile hamburger menu ---------- */
  (function initMobileMenu() {
    const btn = $('mobileMenuBtn');
    const menu = $('mobileMenu');
    const overlay = $('mobileMenuOverlay');
    const closeBtn = $('mobileMenuClose');
    const nav = $('mobileMenuNav');
    if (!btn || !menu || !overlay || !nav) return;
    const items = [
      { group: 'Main' },
      { href: '#setupOptionsSection', label: 'Setup options', icon: '🧭' },
      { href: '#hotspotSection', label: 'Share internet', icon: '📶' },
      { href: '#posterSection', label: 'Client poster', icon: '🧾' },
      { href: '#biz', label: 'Earnings', icon: '💰' },
      { href: '#clientsSection', label: 'Connected clients', icon: '👥' },
      { group: 'Sales' },
      { href: '#vouchersSection', label: 'Vouchers', icon: '🎟️' },
      { href: '#awardSection', label: 'Award free time', icon: '🎁' },
      { href: '#voucherInventorySection', label: 'Voucher list', icon: '📋' },
      { href: '#paymentsSection', label: 'M-Pesa payments', icon: '📲' },
      { href: '#portalConfigSection', label: 'Packages & portal', icon: '🏷️' },
      { href: '#smsSection', label: 'SMS messages', icon: '✉️' },
      { group: 'Portal' },
      { href: '#portalThemeSection', label: 'Appearance', icon: '🎨' },
      { href: '#rcSection', label: 'Reconnect by phone', icon: '🔁' },
      { href: '#sndSection', label: 'Connection sound', icon: '🔔' },
      { href: '#grSection', label: 'Portal greeting', icon: '👋' },
      { href: '#tvSection', label: 'Link a TV', icon: '📺' },
      { group: 'Operations' },
      { href: '#outageSection', label: 'Outage & recovery', icon: '🛠️' },
      { href: '#secSection', label: 'Security', icon: '🔒' },
      { group: 'System' },
      { href: '#updateSection', label: 'App update', icon: '⬆️' },
      { href: '#rootSetupSection', label: 'Root auto sign-in', icon: '🔐' },
      { href: '#noRootSection', label: 'Router / Pi hotspot', icon: '🛠️' }
    ];
    nav.replaceChildren();
    items.forEach((it) => {
      if (it.group) {
        const g = document.createElement('div');
        g.className = 'mobile-menu-group';
        g.textContent = it.group;
        nav.appendChild(g);
        return;
      }
      const target = document.querySelector(it.href);
      if (!target) return;
      const a = document.createElement('button');
      a.type = 'button';
      a.className = 'mobile-menu-link';
      const ic = document.createElement('span');
      ic.className = 'menu-icon';
      ic.setAttribute('aria-hidden', 'true');
      ic.textContent = it.icon;
      const tx = document.createElement('span');
      tx.textContent = it.label;
      a.append(ic, tx);
      a.addEventListener('click', () => {
        close();
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      nav.appendChild(a);
    });
    function open() {
      menu.classList.add('is-open');
      overlay.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
      btn.setAttribute('aria-label', 'Close menu');
      menu.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    }
    function close() {
      menu.classList.remove('is-open');
      overlay.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', 'Open menu');
      menu.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    btn.addEventListener('click', open);
    if (closeBtn) closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.classList.contains('is-open')) close(); });
  })();

  /* ---------- Mobile share controls (hotspot + VPN + link) ---------- */
  (function initDeviceControls() {
    const native = window.SynthNative;
    const section = $('hotspotSection');
    if (!section) return;
    let gateInfo = null;
    let lastPaidSsid = '';
    const PROXY_PORT = 8081;
    const portalUrl = () => {
      if (gateInfo) return gateInfo.portalUrl || '';
      let ip = '';
      try {
        ip = (native && native.portalIpAddress && native.portalIpAddress())
          || (native && native.wifiIpAddress && native.wifiIpAddress()) || '';
      } catch (e) { ip = ''; }
      return ip ? `http://${ip}:8080/login` : '';
    };
    const proxyHost = () => (gateInfo && gateInfo.proxyHost) ? String(gateInfo.proxyHost) : '';
    const proxyPort = () => Number(gateInfo && gateInfo.proxyPort) || PROXY_PORT;
    const proxyAddress = () => proxyHost() ? `${proxyHost()}:${proxyPort()}` : '';
    const gateOn = () => !!(gateInfo && gateInfo.gate && gateInfo.gate.active === true);
    const mark = (ok, label, hint) => {
      const row = el('div', 'status-row');
      const m = el('span', 'status-mark ' + (ok ? 'is-on' : 'is-off'), ok ? '✓' : '✗');
      const body = el('span');
      body.append(el('span', 'status-label', label));
      if (hint) body.append(document.createTextNode(' '), el('span', 'status-hint', '— ' + hint));
      row.append(m, body);
      return row;
    };
    const hotspotLine = el('div', 'status-row');
    const SECURITY_LABELS = { 0: 'Open (no password)', 1: 'WPA2-Personal', 2: 'WPA2/WPA3-Personal', 3: 'WPA3-Personal', 4: 'Enhanced Open (no password)', 5: 'Enhanced Open (no password)' };
    const SOURCE_LABELS = { wifi: 'Wi-Fi', mobile: 'Mobile data', ethernet: 'Ethernet', none: 'No internet' };
    function readHotspotInfo() {
      if (!native || !native.hotspotInfo) return null;
      try { return JSON.parse(String(native.hotspotInfo())); } catch (e) { return null; }
    }
    function factRow(label, value, tone) {
      const row = el('div', 'hotspot-fact');
      row.append(el('span', '', label), el('strong', tone ? 'is-' + tone : '', value));
      return row;
    }
    function adviceItem(text, tone) {
      return el('li', tone ? 'is-' + tone : '', text);
    }
    function renderPhoneHotspot(info) {
      const panel = $('phoneHotspotPanel');
      if (!panel) return;
      const stateEl = $('phoneHotspotState');
      const facts = $('phoneHotspotFacts');
      const advice = $('phoneHotspotAdvice');
      const pill = $('hStatePill');
      const stat = $('statHot');
      if (!info) {
        stateEl.textContent = 'Paid hotspot: status not available';
        panel.classList.remove('is-on', 'is-off');
        facts.replaceChildren();
        advice.replaceChildren(adviceItem('Phone controls work only inside the SynthNetGo app.'));
        if (pill) { pill.textContent = 'CHECKING'; pill.className = 'status-pill is-checking'; }
        return;
      }
      const paid = info.paid || {};
      const paidOn = paid.active === true;
      const paidGate = paid.gateOn === true;
      const captiveOn = paid.captiveOn === true;
      const on = info.on === true;
      const known = info.known !== false;
      const ungatedNormal = on && !paidOn;
      stateEl.textContent = paidOn
        ? (paidGate ? ('Paid hotspot is ON — payment gate ON' + (captiveOn ? ' · auto sign-in ON' : ' · auto sign-in OFF')) : 'Paid hotspot is ON — payment gate OFF')
        : (ungatedNormal ? 'Phone hotspot is ON — NOT GATED' : (known ? 'Paid hotspot is OFF' : 'Paid hotspot: status unknown'));
      panel.classList.toggle('is-on', on);
      panel.classList.toggle('is-off', known && !on);
      if (pill) {
        pill.textContent = paidGate ? 'GATE ON' : ungatedNormal ? 'NOT GATED' : 'GATE OFF';
        pill.className = 'status-pill ' + (paidGate ? 'is-good' : 'is-warn');
      }
      if (stat) { stat.textContent = on ? 'ON' : 'OFF'; stat.className = 'text-2xl font-extrabold ' + (on ? 'text-emerald-400' : 'text-rose-400'); }

      const sec = Number(info.security);
      const secLabel = SECURITY_LABELS[sec] || 'Could not read';
      const secGood = sec === 1 || sec === 2 || sec === 3;
      const noPassword = sec === 0 || sec === 4 || sec === 5;
      const src = info.source || 'unknown';
      facts.replaceChildren(
        factRow('Payment gate', paidGate ? 'ON' : 'OFF', paidGate ? 'good' : 'warn'),
        factRow('Auto sign-in page', captiveOn ? 'ON (root)' : 'OFF', captiveOn ? 'good' : 'warn'),
        factRow('Security', secLabel, secGood ? 'good' : (noPassword ? '' : 'warn')),
        factRow('Internet source', SOURCE_LABELS[src] || 'Could not read', src === 'none' ? 'bad' : 'good'),
        factRow('Wi-Fi', info.wifiOn ? 'On' : 'Off', '')
      );

      advice.replaceChildren();
      if (ungatedNormal) advice.append(adviceItem('The phone\'s normal hotspot is ON. It is NOT gated, so clients can use your internet without paying. Turn it off in Phone hotspot settings, then tap Start paid hotspot.', 'bad'));
      if (paidGate) advice.append(adviceItem('Payment gate is ON. Unpaid clients have no internet. They can reach only the portal. Clients that paid get internet through the gate proxy.', 'good'));
      else if (paidOn) advice.append(adviceItem('The paid hotspot is on, but the gate proxy is not running. Tap Stop paid hotspot, then Start paid hotspot.', 'bad'));
      else if (!ungatedNormal) {
        advice.append(adviceItem('Paid hotspot is OFF. Turn on mobile data (or another internet source), then tap Start paid hotspot.', 'bad'));
      }
      if (paidOn) {
        advice.append(adviceItem('App hotspot name: ' + (paid.ssid || info.ssid || '–') + (paid.password ? ' · password: ' + paid.password : '') + '. Clients join this exact name. Android sets the name and password; SynthNetGo cannot rename it.', ''));
        advice.append(adviceItem('The phone\'s normal hotspot has a different Wi-Fi name and is NOT gated. Turn it off in Phone hotspot settings.', ''));
      }
      if (secGood) advice.append(adviceItem('Hotspot security is ' + secLabel + '. Clients must enter the password before they can join.', 'good'));
      else if (sec === 0 || sec === 4 || sec === 5) advice.append(adviceItem('Hotspot security is ' + secLabel + '. Clients can join without a password. This is your business choice.', ''));
      else if (!paidOn) advice.append(adviceItem('The app cannot read the phone\'s normal hotspot security. Start the paid hotspot. Android then gives it a protected name and password, shown here.', 'warn'));
      if (src === 'mobile') advice.append(adviceItem('Internet source is mobile data. Paid clients use your mobile data bundle.', 'good'));
      else if (src === 'wifi') advice.append(adviceItem('Internet source is Wi-Fi. The gate gives paid clients internet from the phone\'s current connection. If the hotspot will not start while Wi-Fi is on, turn Wi-Fi off and use mobile data.', 'warn'));
      else if (src === 'ethernet') advice.append(adviceItem('Internet source is Ethernet (USB or LAN).', 'good'));
      else if (src === 'none') advice.append(adviceItem('This phone has no internet now. Turn on mobile data. Clients cannot browse without the phone\'s internet.', 'bad'));
      if (captiveOn) advice.append(adviceItem('Auto sign-in page is ON with root. A client that joins the paid hotspot gets the portal sign-in page by itself. The client must keep mobile data off.', 'good'));
      else if (paidOn) advice.append(adviceItem('Auto sign-in page is OFF. Without root, share the client steps, QR code or portal link with clients. To turn it on, root the phone with Magisk or KernelSU, allow root for SynthNetGo, then restart the paid hotspot.', 'warn'));
      else advice.append(adviceItem('Auto sign-in page needs root access on this phone. Without root, share the client steps, QR code or portal link.', ''));
      if (paidGate && proxyHost()) advice.append(adviceItem('After a client pays, they must set the Wi-Fi proxy to ' + proxyAddress() + ' and keep mobile data off. Apps that ignore the Wi-Fi proxy will not get internet.' + (captiveOn ? ' Root auto sign-in only opens the sign-in page; it does not remove the proxy step.' : ''), ''));
      else advice.append(adviceItem('Start the paid hotspot to get the Wi-Fi name, password and proxy address for clients.', ''));
    }
    function refreshDeviceStatus() {
      const box = $('deviceStatus');
      if (!box) return;
      const url = portalUrl();
      const linkEl = $('clientPortalLink');
      if (linkEl) linkEl.textContent = url || 'Start the paid hotspot to get the link.';
      const altLinkEl = $('altPortalLink');
      if (altLinkEl) altLinkEl.textContent = url || 'Connect the phone to the router or computer network first.';
      const wifi = !!native && !!native.isWifiEnabled();
      const perm = !!native && !!native.hasHotspotPermission();
      const info = readHotspotInfo();
      const paid = (info && info.paid) || {};
      const normalOn = !!(info && info.on === true && paid.active !== true);
      const paidOn = paid.active === true;
      const cap = (gateInfo && gateInfo.captive) || {};
      const captiveOn = cap.active === true || paid.captiveOn === true;
      const rows = [
        mark(gateOn(), 'Paid hotspot + payment gate', gateOn() ? 'on' : (paidOn ? 'hotspot on, gate off — restart the paid hotspot' : 'off — tap Start paid hotspot')),
        mark(captiveOn, 'Auto sign-in page', captiveOn ? 'on · root' : 'off — root needed; clients use link or QR'),
        mark(wifi, 'Wi-Fi', wifi ? 'on' : 'off — not required. Turn it on only if the phone refuses to start its hotspot'),
        mark(perm, 'Hotspot permission', perm ? 'allowed' : 'needed for the paid hotspot'),
        hotspotLine
      ];
      if (normalOn) rows.splice(4, 0, mark(false, 'Normal phone hotspot', 'on — NOT GATED; turn it off in Phone hotspot settings'));
      box.replaceChildren(...rows);
      const permBtn = $('permissionBtn');
      if (permBtn) {
        permBtn.classList.toggle('hidden', !native || perm);
        permBtn.onclick = () => { if (native) native.requestHotspotPermission(); setTimeout(refreshDeviceStatus, 1200); };
      }
      renderPhoneHotspot(info);
      updatePoster();
      if (!native) {
        hotspotLine.replaceChildren(el('span', 'status-mark is-muted', '·'), el('span', 'status-hint', 'Phone controls work only inside the SynthNetGo app.'));
        return;
      }
      // Only call the admin API when signed in. On the password screen there is no token,
      // so calling it returned 401, ran lock() and cleared the password the operator was typing.
      if (token) {
        api('/hotspot').then((d) => {
          gateInfo = d;
          const active = !!d.active;
          const g = d.gate || {};
          const on = !!(active && g.active === true);
          const m = el('span', 'status-mark ' + (on ? 'is-on' : 'is-muted'), on ? '✓' : '·');
          const body = el('span');
          body.append(el('span', 'status-label', 'Paid hotspot'));
          body.append(el('span', 'status-hint', on
            ? (' — on · ' + (d.ssid || 'SynthNetGo') + ' · gate ON')
            : (active ? ' — on · gate OFF (restart it)' : ' — off · gate OFF')));
          hotspotLine.replaceChildren(m, body);
          const proxyEl = $('gateProxyAddress');
          if (proxyEl) proxyEl.textContent = (g.host ? (g.host + ':' + (g.port || PROXY_PORT)) : 'Start the paid hotspot first.');
          // The app creates a fresh hotspot name for each paid session. Keep the poster in step.
          if (d.active && d.ssid && d.ssid !== lastPaidSsid) {
            lastPaidSsid = d.ssid;
            if (posterSsidIn) posterSsidIn.value = d.ssid;
            if (posterPassIn) posterPassIn.value = d.password || '';
            savePoster();
          }
          updatePoster();
        }).catch(() => {
          hotspotLine.replaceChildren(el('span', 'status-mark is-muted', '·'), el('span', 'status-hint', 'Paid hotspot'));
        });
      } else {
        hotspotLine.replaceChildren(el('span', 'status-mark is-muted', '·'), el('span', 'status-hint', 'Paid hotspot'));
      }
    }
    const startBtn = $('startHotspotBtn');
    const setStartBusy = (busy) => { if (startBtn) startBtn.disabled = busy; };
    window.__synthRefresh = () => { refreshDeviceStatus(); };
    const altCopyBtn = $('altPortalCopyBtn');
    if (altCopyBtn) altCopyBtn.onclick = async () => {
      const url = portalUrl();
      if (!url) { toast('Connect the phone to the router or computer network first.'); return; }
      const ok = await copyText(url);
      toast(ok ? 'Sign-in link copied' : 'Copy failed. Select the link and copy it.');
    };
    const copyProxyBtn = $('copyProxyBtn');
    if (copyProxyBtn) copyProxyBtn.onclick = async () => {
      if (!proxyHost()) { toast('Start the paid hotspot first.'); return; }
      const ok = await copyText(proxyAddress());
      toast(ok ? 'Proxy address copied' : 'Copy failed. Select the address and copy it.');
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDeviceStatus(); });
    if (native) {
      if (startBtn) startBtn.onclick = async () => {
        if (!token) return;
        $('deviceMsg').textContent = 'Starting paid hotspot and payment gate… This can take a few seconds.';
        setStartBusy(true);
        try {
          const d = await api('/hotspot', { method: 'POST', body: { action: 'start' } });
          gateInfo = d;
          $('deviceMsg').textContent = d.message || (d.ok ? 'Paid hotspot is on. The payment gate is ON.' : 'Could not start the paid hotspot.');
          if (!d.ok) toast(d.message || 'Could not start the paid hotspot.');
        } catch (e) {
          $('deviceMsg').textContent = e.message;
          toast(e.message);
        } finally {
          setStartBusy(false);
          refreshDeviceStatus();
          updatePoster();
        }
      };
      const stopBtn = $('stopHotspotBtn');
      if (stopBtn) stopBtn.onclick = async () => {
        if (!token) return;
        $('deviceMsg').textContent = 'Turning off the paid hotspot and payment gate…';
        try {
          const d = await api('/hotspot', { method: 'POST', body: { action: 'stop' } });
          gateInfo = d;
          $('deviceMsg').textContent = d.message || 'Paid hotspot is off. The payment gate is OFF.';
        } catch (e) {
          $('deviceMsg').textContent = e.message;
        }
        refreshDeviceStatus();
        updatePoster();
      };
      $('hotspotSettingsBtn').onclick = () => { native.openHotspotSettings(); $('deviceMsg').textContent = 'Opened phone hotspot settings. Use it only to turn off a normal hotspot. A normal hotspot is not gated.'; setTimeout(refreshDeviceStatus, 1500); };
      $('internetSettingsBtn').onclick = () => { if (native.openInternetSettings) native.openInternetSettings(); else native.openWifiSettings(); $('deviceMsg').textContent = 'Opened internet settings. Check that mobile data is on.'; setTimeout(refreshDeviceStatus, 1500); };
      $('wifiSettingsBtn').onclick = () => { native.openWifiSettings(); setTimeout(refreshDeviceStatus, 1500); };
      setInterval(refreshDeviceStatus, 3000);
    } else {
      section.querySelectorAll('[data-native-only]').forEach((n) => { n.disabled = true; });
      $('deviceMsg').textContent = 'Phone controls work only inside the SynthNetGo app.';
    }
    /* ---------- App update ---------- */
    const updatePill = $('updatePill');
    const updateMsg = $('updateMsg');
    const updateProgressWrap = $('updateProgressWrap');
    const updateProgressBar = $('updateProgressBar');
    const updateProgressText = $('updateProgressText');
    const updateCheckBtn = $('updateCheckBtn');
    const updateDownloadBtn = $('updateDownloadBtn');
    const updateInstallBtn = $('updateInstallBtn');
    const updateOpenBtn = $('updateOpenBtn');
    const appVersionNow = $('appVersionNow');
    const banner = $('updateBanner');
    const bannerMsg = $('updateBannerMsg');
    const bannerProgressWrap = $('updateBannerProgressWrap');
    const bannerProgressBar = $('updateBannerProgressBar');
    const bannerProgressText = $('updateBannerProgressText');
    const bannerNowBtn = $('updateBannerNow');
    const bannerLaterBtn = $('updateBannerLater');
    let updateState = { current: '', latest: null, available: false, downloadUrl: '', releaseUrl: '' };
    function setUpdatePill(text, cls) { if (updatePill) { updatePill.textContent = text; updatePill.className = 'status-pill ' + cls; } }
    function setUpdateMsg(text) { if (updateMsg) updateMsg.textContent = text; }
    function setBannerMsg(text) { if (bannerMsg) bannerMsg.textContent = text; }
    function showBanner() { if (banner) banner.classList.remove('hidden'); }
    function hideBanner() { if (banner) banner.classList.add('hidden'); }
    function showProgress(pct, downloaded, total) {
      const safe = Math.max(1, Math.min(100, pct || 0));
      if (updateProgressWrap) updateProgressWrap.classList.remove('hidden');
      if (updateProgressBar) updateProgressBar.style.width = safe + '%';
      if (bannerProgressWrap) bannerProgressWrap.classList.remove('hidden');
      if (bannerProgressBar) bannerProgressBar.style.width = safe + '%';
      if (updateProgressText || bannerProgressText) {
        const mb = (n) => (Number(n) / (1024*1024)).toFixed(1);
        const txt = safe + '% · ' + mb(downloaded) + ' MB of ' + mb(total) + ' MB';
        if (updateProgressText) updateProgressText.textContent = txt;
        if (bannerProgressText) bannerProgressText.textContent = txt;
      }
    }
    function showUpdateButtons() {
      if (updateDownloadBtn) updateDownloadBtn.classList.toggle('hidden', true);
      if (updateInstallBtn) updateInstallBtn.classList.toggle('hidden', true);
      if (updateOpenBtn) updateOpenBtn.classList.toggle('hidden', !updateState.releaseUrl);
    }
    function applyUpdateInfo(info) {
      updateState.current = (info && info.current) || (native && native.appVersion ? native.appVersion() : '');
      if (appVersionNow) appVersionNow.textContent = updateState.current || 'unknown';
      const latest = info && info.latest;
      updateState.latest = latest || null;
      updateState.available = !!(info && info.updateAvailable);
      updateState.downloadUrl = (latest && latest.downloadUrl) || '';
      updateState.releaseUrl = info && info.releaseUrl ? info.releaseUrl : (latest && latest.releaseUrl) || '';
      if (info && info.error) {
        setUpdatePill('OFFLINE', 'is-warn');
        setUpdateMsg('Could not reach the release service. The app keeps running normally. Try again later.');
        hideBanner();
      } else if (updateState.available) {
        setUpdatePill('UPDATE READY', 'is-warn');
        const ver = (latest && latest.version) ? ('v' + latest.version) : 'a newer release';
        const message = 'A new version ' + ver + ' is available. Your settings and data are kept during the update.';
        setUpdateMsg(message);
        setBannerMsg('SynthNetGo ' + ver + ' is ready. Tap Update now to download and install it. Your settings and data are kept.');
        if (updateOpenBtn) updateOpenBtn.onclick = () => { if (updateState.releaseUrl) window.open(updateState.releaseUrl, '_blank', 'noopener,noreferrer'); };
        showBanner();
      } else {
        setUpdatePill('UP TO DATE', 'is-good');
        setUpdateMsg('You are running the latest SynthNetGo release (v' + (updateState.current || '') + ').');
        hideBanner();
      }
      showUpdateButtons();
    }
    function checkForUpdate() {
      setUpdatePill('CHECKING', 'is-checking');
      setUpdateMsg('Checking for a newer release…');
      if (updateCheckBtn) updateCheckBtn.disabled = true;
      if (!native || !native.checkAppUpdate) {
        setUpdatePill('BROWSER', 'is-warn');
        setUpdateMsg('Update checks work only inside the SynthNetGo app.');
        if (updateCheckBtn) updateCheckBtn.disabled = false;
        return;
      }
      try { native.checkAppUpdate(); } catch (e) { window.__synthUpdateError('Could not start the update check.'); if (updateCheckBtn) updateCheckBtn.disabled = false; }
      setTimeout(() => { if (updateCheckBtn && updateCheckBtn.disabled) updateCheckBtn.disabled = false; }, 20000);
    }
    function startUpdateDownload() {
      if (!updateState.downloadUrl) return;
      if (native && native.canInstallPackages && !native.canInstallPackages()) {
        try { native.requestInstallPermission(); } catch (e) {}
        setUpdatePill('PERMISSION', 'is-warn');
        setUpdateMsg('Allow SynthNetGo to install apps in the settings that opened, then tap Update now again.');
        setBannerMsg('Allow SynthNetGo to install apps in the settings that opened, then tap Update now again.');
        return;
      }
      setUpdatePill('DOWNLOADING', 'is-checking');
      setUpdateMsg('Downloading update… 0%');
      setBannerMsg('Downloading update… 0%');
      if (updateProgressBar) updateProgressBar.style.width = '0%';
      if (bannerProgressBar) bannerProgressBar.style.width = '0%';
      if (updateProgressWrap) updateProgressWrap.classList.remove('hidden');
      if (bannerProgressWrap) bannerProgressWrap.classList.remove('hidden');
      try { if (native && native.downloadUpdate) native.downloadUpdate(updateState.downloadUrl); } catch (e) { window.__synthUpdateError('Could not start the download.'); }
    }
    window.__synthUpdateCheckResult = (raw) => {
      let info = null;
      try { info = JSON.parse(raw || '{}'); } catch (e) { info = {}; }
      applyUpdateInfo(info);
      if (updateCheckBtn) updateCheckBtn.disabled = false;
    };
    window.__synthUpdateStatus = (message) => { setUpdateMsg(message || 'Working…'); setBannerMsg(message || 'Working…'); };
    window.__synthUpdateProgress = (pct, downloaded, total) => {
      const safe = Math.max(1, Math.min(100, (pct || 0)));
      showProgress(safe, downloaded, total);
    };
    window.__synthUpdateReady = (path, size) => {
      showProgress(100, size, size);
      setUpdatePill('INSTALLING', 'is-good');
      setUpdateMsg('Download complete. Opening the installer… Your data is kept.');
      setBannerMsg('Download complete. Opening the installer… Follow the prompts to finish.');
      if (bannerNowBtn) bannerNowBtn.disabled = true;
      setTimeout(() => {
        try { if (native && native.installUpdate) native.installUpdate(); } catch (e) {}
      }, 700);
    };
    window.__synthUpdateError = (message) => {
      setUpdatePill('ERROR', 'is-warn');
      setUpdateMsg(message || 'Something went wrong.');
      setBannerMsg(message || 'Something went wrong.');
      if (bannerProgressWrap) bannerProgressWrap.classList.add('hidden');
      if (updateProgressWrap) updateProgressWrap.classList.add('hidden');
      if (bannerNowBtn) bannerNowBtn.disabled = false;
    };
    if (updateCheckBtn) updateCheckBtn.onclick = () => checkForUpdate();
    if (updateDownloadBtn) updateDownloadBtn.onclick = () => startUpdateDownload();
    if (bannerNowBtn) bannerNowBtn.onclick = () => startUpdateDownload();
    if (bannerLaterBtn) bannerLaterBtn.onclick = () => hideBanner();
    if (appVersionNow) appVersionNow.textContent = (native && native.appVersion) ? native.appVersion() : 'unknown';
    if (native) {
      setTimeout(checkForUpdate, 1200);
    }

    const copyBtn = $('copyPortalLinkBtn');
    if (copyBtn) copyBtn.onclick = async () => {
      const url = portalUrl();
      if (!url) { toast('Start the paid hotspot first.'); return; }
      const ok = await copyText(url);
      toast(ok ? 'Portal link copied' : 'Copy failed. Select the link and copy it.');
    };

    /* ---------- Client poster (QR code, hotspot name, password) ---------- */
    const posterSsidIn = $('posterSsidIn');
    const posterPassIn = $('posterPassIn');
    const POSTER_SSID_KEY = 'synthnet.poster.ssid';
    const POSTER_PASS_KEY = 'synthnet.poster.pass';
    let posterQrUrl = null;
    const readSaved = (key) => { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } };
    const savePoster = () => {
      try {
        if (posterSsidIn) { const v = posterSsidIn.value.trim(); if (v) localStorage.setItem(POSTER_SSID_KEY, v); else localStorage.removeItem(POSTER_SSID_KEY); }
        if (posterPassIn) { const v = posterPassIn.value; if (v) localStorage.setItem(POSTER_PASS_KEY, v); else localStorage.removeItem(POSTER_PASS_KEY); }
      } catch (e) {}
    };
    function drawPosterQr(url) {
      const box = $('posterQr');
      if (!box) return;
      if (!url) {
        posterQrUrl = null;
        box.replaceChildren(el('p', 'poster-qr-empty', 'Start the paid hotspot first. The QR code needs the portal link.'));
        return;
      }
      if (url === posterQrUrl) return;
      posterQrUrl = url;
      try {
        const qr = qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        box.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 16, scalable: true, alt: 'QR code for ' + url });
      } catch (e) {
        posterQrUrl = null;
        box.replaceChildren(el('p', 'poster-qr-empty', 'Could not make the QR code. Use the link below.'));
      }
    }
    function updatePoster() {
      if (!$('posterSection')) return;
      const url = portalUrl();
      const linkEl = $('posterLinkText');
      if (linkEl) linkEl.textContent = url || 'Start the paid hotspot first.';
      const ssid = posterSsidIn ? posterSsidIn.value.trim() : '';
      const pass = posterPassIn ? posterPassIn.value : '';
      const ssidOut = $('posterSsidOut');
      const passOut = $('posterPassOut');
      if (ssidOut) ssidOut.textContent = ssid || 'your hotspot name';
      if (passOut) passOut.textContent = pass || 'no password';
      const proxy = proxyAddress();
      const proxyOut = $('posterProxyOut');
      const proxyText = $('posterProxyText');
      if (proxyOut) proxyOut.textContent = proxy || 'the proxy address shown in the app';
      if (proxyText) proxyText.textContent = proxy || 'Start the paid hotspot first.';
      drawPosterQr(url);
    }
    function readPhoneHotspot() {
      const info = native ? readHotspotInfo() : null;
      const paid = (info && info.paid) || {};
      if (paid.active === true) return { ssid: String(paid.ssid || ''), pass: String(paid.password || '') };
      return { ssid: '', pass: '' };
    }
    if (posterSsidIn && !posterSsidIn.value) posterSsidIn.value = readSaved(POSTER_SSID_KEY);
    if (posterPassIn && !posterPassIn.value) posterPassIn.value = readSaved(POSTER_PASS_KEY);
    const phoneHotspot = readPhoneHotspot();
    if (posterSsidIn && !posterSsidIn.value.trim() && phoneHotspot.ssid) posterSsidIn.value = phoneHotspot.ssid;
    if (posterPassIn && !posterPassIn.value && phoneHotspot.pass) posterPassIn.value = phoneHotspot.pass;
    [posterSsidIn, posterPassIn].forEach((inp) => {
      if (inp) inp.addEventListener('input', () => { savePoster(); updatePoster(); });
    });
    const posterFillBtn = $('posterFillBtn');
    if (posterFillBtn) posterFillBtn.onclick = () => {
      const msg = $('posterMsg');
      const found = readPhoneHotspot();
      if (posterSsidIn && found.ssid) posterSsidIn.value = found.ssid;
      if (posterPassIn && found.pass) posterPassIn.value = found.pass;
      savePoster();
      updatePoster();
      if (msg) msg.textContent = (found.ssid || found.pass)
        ? 'Filled from the paid hotspot. This is the name clients join.'
        : 'Start the paid hotspot first. The poster must show the app hotspot name and password, not the phone\'s normal hotspot.';
    };
    const posterCopyBtn = $('posterCopyBtn');
    if (posterCopyBtn) posterCopyBtn.onclick = async () => {
      const url = portalUrl();
      if (!url) { toast('Start the paid hotspot first.'); return; }
      const ok = await copyText(url);
      toast(ok ? 'Portal link copied' : 'Copy failed. Select the link and copy it.');
    };
    function clientStepsText() {
      const url = portalUrl() || 'the portal link shown in the app';
      const ssid = (posterSsidIn && posterSsidIn.value.trim()) || 'the app hotspot name';
      const pass = (posterPassIn && posterPassIn.value) || 'the hotspot password';
      const proxy = proxyAddress() || 'the proxy address shown in the app';
      return [
        'Join my Wi-Fi hotspot to buy internet.',
        '1. Turn off mobile data on your phone.',
        '2. Join Wi-Fi network: ' + ssid,
        '3. Password: ' + pass,
        '4. The sign-in page may open by itself. If it does not, open this link: ' + url,
        '5. Choose a package and pay with M-Pesa.',
        '6. After you pay, set Wi-Fi proxy to: ' + proxy,
        'Keep mobile data off while you use the internet.'
      ].join('\n');
    }
    const shareClientBtn = $('shareClientBtn');
    if (shareClientBtn) shareClientBtn.onclick = () => {
      const text = clientStepsText();
      const native = window.SynthNative;
      if (native && native.shareText) {
        let ok = false;
        try { ok = !!native.shareText(text, 'SynthNetGo client setup'); } catch (e) { ok = false; }
        if (!ok) copyText(text).then((c) => toast(c ? 'Client steps copied' : 'Share failed.'));
        else toast('Opened share sheet.');
      } else {
        copyText(text).then((ok) => toast(ok ? 'Client steps copied' : 'Copy failed.'));
      }
    };
    const shareLinkBtn = $('shareLinkBtn');
    if (shareLinkBtn) shareLinkBtn.onclick = () => {
      const url = portalUrl();
      if (!url) { toast('Start the paid hotspot first.'); return; }
      const native = window.SynthNative;
      if (native && native.shareText) {
        let ok = false;
        try { ok = !!native.shareText(url, 'SynthNetGo portal link'); } catch (e) { ok = false; }
        if (!ok) copyText(url).then((c) => toast(c ? 'Link copied' : 'Share failed.'));
        else toast('Opened share sheet.');
      } else {
        copyText(url).then((ok) => toast(ok ? 'Link copied' : 'Copy failed.'));
      }
    };
    const sendSmsBtn = $('sendSmsBtn');
    if (sendSmsBtn) sendSmsBtn.onclick = () => {
      const phone = ($('smsPhoneInput') && $('smsPhoneInput').value.trim()) || '';
      const url = portalUrl();
      if (!url) { toast('Start the paid hotspot first.'); return; }
      const body = 'Join my Wi-Fi for internet. Turn off mobile data, join the hotspot, then open: ' + url;
      const native = window.SynthNative;
      if (native && native.sendSms) {
        let ok = false;
        try { ok = !!native.sendSms(phone, body); } catch (e) { ok = false; }
        if (!ok) toast('Could not open SMS.');
        else toast('Opened SMS app.');
      } else {
        copyText(body).then((ok) => toast(ok ? 'Message copied. Paste it into SMS.' : 'Copy failed.'));
      }
    };
    updatePoster();
    refreshDeviceStatus();
  })();

  /* ---------- Boot ---------- */
  async function start() {
    try { await api('/clients'); } catch (e) { return lock(e.message); }
    $('gate').classList.add('hidden'); $('app').classList.remove('hidden');
    await loadTiers(); loadClients(); loadVouchers(); loadPayments().catch(() => {});
    loadPortalContent().catch((e) => toast(e.message)); loadTheme().catch((e) => toast(e.message));
    SynthAdmin.onStart.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    timers.push(setInterval(() => { if (!document.hidden) loadClients().catch(() => {}); }, 5000));
    timers.push(setInterval(() => { if (!document.hidden) loadPayments().catch(() => {}); }, 15000));
  }
  async function refreshGate(message) {
    $('app').classList.add('hidden'); $('gate').classList.remove('hidden');
    $('gateMsg').textContent = message || '';
    $('forgotBox').classList.add('hidden'); $('recoveryBox').classList.add('hidden'); $('gateCard').classList.remove('hidden');
    let d = {};
    try {
      const r = await fetch('/api/admin-auth/status', { headers: { 'x-admin-token': token } });
      d = await r.json();
    } catch (e) { d = {}; }
    setupMode = !d.passwordSet;
    $('tokenConfirm').classList.toggle('hidden', !setupMode);
    $('tokenConfirm').required = setupMode;
    $('tokenInput').value = '';
    $('tokenInput').placeholder = setupMode ? 'Create admin password (8+ characters)' : 'Admin password';
    $('tokenBtn').textContent = setupMode ? 'Create password' : 'Unlock';
    document.querySelector('#gate h1').textContent = setupMode ? 'Create your admin password' : 'SYNTHNET Admin';
    $('gateIntro').textContent = setupMode
      ? 'Welcome. This is the first time. Create a password for the admin dashboard on this phone. You will use it each time you open the dashboard, and you can change it later in Security.'
      : 'Enter your admin password to open the dashboard on this phone. You stay signed in on this phone for 12 hours, even after a restart.';
    $('forgotBtn').classList.toggle('hidden', setupMode);
    if (d.authenticated) { $('gateMsg').textContent = ''; await start(); }
  }
  $('tokenBtn').onclick = async () => {
    const button = $('tokenBtn');
    const password = $('tokenInput').value;
    const message = $('gateMsg');
    if (setupMode) {
      if (password.length < 8) { message.textContent = 'Use at least 8 characters.'; return; }
      if (password !== $('tokenConfirm').value) { message.textContent = 'The passwords do not match.'; return; }
    } else if (!password) { message.textContent = 'Enter your admin password.'; return; }
    button.disabled = true;
    button.textContent = setupMode ? 'Creating…' : 'Checking…';
    message.textContent = '';
    try {
      const r = await fetch('/api/admin-auth/' + (setupMode ? 'setup' : 'login'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        message.textContent = d.error || 'Could not unlock. Try again.';
        if (d.needSetup) await refreshGate(message.textContent);
        return;
      }
      token = d.token;
      saveSession(token);
      $('tokenInput').value = ''; $('tokenConfirm').value = '';
      if (setupMode && d.recoveryCode) {
        $('recoveryCodeText').textContent = d.recoveryCode;
        $('recoveryCopyMsg').textContent = '';
        $('recoveryCopyBtn').disabled = false;
        $('recoveryCopyBtn').textContent = 'Copy code';
        $('recoveryCopyBtn').onclick = async () => {
          const ok = await copyText(d.recoveryCode);
          $('recoveryCopyBtn').textContent = ok ? 'Copied ✓' : 'Copy code';
          $('recoveryCopyMsg').textContent = ok ? 'Copied. Keep this code safe.' : 'Select the code and copy it.';
          if (ok) setTimeout(() => { $('recoveryCopyBtn').textContent = 'Copy code'; }, 2500);
        };
        $('gateCard').classList.add('hidden');
        $('recoveryBox').classList.remove('hidden');
        $('recoveryContinue').onclick = () => { $('recoveryBox').classList.add('hidden'); start(); };
        return;
      }
      await start();
    } catch (e) {
      message.textContent = e.message || 'Could not reach the admin server.';
    } finally {
      button.disabled = false;
      button.textContent = setupMode ? 'Create password' : 'Unlock';
    }
  };
  $('forgotBtn').onclick = () => {
    $('gateCard').classList.add('hidden');
    $('forgotBox').classList.remove('hidden');
    $('forgotMsg').textContent = '';
  };
  $('forgotBack').onclick = () => {
    $('forgotBox').classList.add('hidden');
    $('gateCard').classList.remove('hidden');
  };
  $('forgotSubmit').onclick = async () => {
    const recoveryCode = $('recoveryCode').value.trim();
    const newPassword = $('forgotNewPassword').value;
    const confirmation = $('forgotConfirm').value;
    const message = $('forgotMsg');
    if (!recoveryCode) { message.textContent = 'Enter your recovery code.'; return; }
    if (newPassword.length < 8) { message.textContent = 'Use at least 8 characters.'; return; }
    if (newPassword !== confirmation) { message.textContent = 'The new passwords do not match.'; return; }
    $('forgotSubmit').disabled = true;
    message.textContent = 'Resetting…';
    try {
      const r = await fetch('/api/admin-auth/reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryCode, newPassword })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { message.textContent = d.error || 'Could not reset. Try again.'; return; }
      token = d.token;
      saveSession(token);
      $('recoveryCode').value = ''; $('forgotNewPassword').value = ''; $('forgotConfirm').value = '';
      await start();
    } catch (e) {
      message.textContent = e.message || 'Could not reach the admin server.';
    } finally {
      $('forgotSubmit').disabled = false;
    }
  };
  $('tokenInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('tokenBtn').click(); });
  $('tokenConfirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('tokenBtn').click(); });
  $('lockBtn').onclick = () => {
    fetch('/api/admin-auth/logout', { method: 'POST', headers: { 'x-admin-token': token } }).catch(() => {});
    lock();
  };
  /* ---------- Root setup check ---------- */
  (function initRootCheck() {
    const btn = $('checkRootBtn');
    const msg = $('checkRootMsg');
    if (!btn) return;
    btn.onclick = () => {
      const native = window.SynthNative;
      if (!native || !native.isRooted) { if (msg) msg.textContent = 'Root check is not available in this build.'; return; }
      btn.disabled = true;
      if (msg) msg.textContent = 'Checking root…';
      setTimeout(() => {
        let ok = false;
        try { ok = !!native.isRooted(); } catch (e) { ok = false; }
        if (msg) msg.textContent = ok
          ? 'Root is ready. Restart the paid hotspot to turn on auto sign-in.'
          : 'Root not found. Root the phone with Magisk or KernelSU, grant root to SynthNetGo, then try again.';
        btn.disabled = false;
      }, 50);
    };
  })();

  refreshGate('');
})();
