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

  const SynthAdmin = window.SynthAdmin = { api: (...a) => api(...a), $, el, badge: (...a) => badge(...a), toast: (m) => toast(m), say: (...a) => say2(...a), onStart: [], onLock: [] };
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 4000); }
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
  $('vCopy').onclick = async () => { try { await navigator.clipboard.writeText($('vText').value); toast('Copied'); } catch { $('vText').select(); toast('Press Ctrl+C to copy'); } };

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
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(festiveInput.value);
        else { festiveInput.focus(); festiveInput.select(); if (!document.execCommand('copy')) throw new Error('copy_unavailable'); }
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

  /* ---------- First-run operator tour (v3) ---------- */
  const tourCard = $('tourCard');
  const tourOverlay = $('tourOverlay');
  const tourSpotlight = $('tourSpotlight');
  const tourDots = $('tourDots');
  const TOUR_COMPLETION_KEY = 'synthnetAdminTour.v3';
  // Keep the callout and spotlight above both the dimming layer and the highlighted dashboard target.
  if (tourCard) { if (tourCard.parentElement !== document.body) document.body.appendChild(tourCard); tourCard.classList.add('hidden'); }
  if (tourSpotlight) { if (tourSpotlight.parentElement !== document.body) document.body.appendChild(tourSpotlight); tourSpotlight.classList.add('hidden'); }
  const tourSteps = [
    { target: '#networkStatusSection', title: 'Start with the gate', text: 'Confirm Hotspot and Internet gate are ON before customers connect. If the gate is unavailable, SYNTHNET keeps the hotspot stopped to prevent free internet leaks.' },
    { target: '#operatorAccountCard', title: 'Link your operator account', text: 'Link this desktop to your SYNTHNET operator account here. Check managed access, open your account page, or unlink this computer. Account buttons stay off in a normal browser; use the desktop app for them.' },
    { target: '#desktopMenus', title: 'Your desktop menus live here', text: 'File, View and Help now sit inside the dashboard under Desktop controls. The old top menu bar is still there: press Alt to show it on Windows.' },
    { target: '#clientsSection', title: 'Watch connected devices', text: 'This is where you see phones, TVs and laptops, their package state, time remaining, and the controls to revoke or award access.' },
    { target: '#paymentsSection', title: 'Connect your own payments', text: 'Configure your own Courtney Tech credentials from Desktop controls > File > Edit settings (.env), restart, then test the connection here. Never share the API key or secret.' },
    { target: '#smsSection', title: 'Add optional SMS', text: 'Use your own SMS.OTS token and approved sender ID in the SMS Connection panel. Save and test with your own number; the token is never displayed. Manage opt-outs in Do not message.' },
    { target: '#festiveMessagesSection', title: 'Share a festive connection message', text: 'Personalize a holiday greeting or offer for a poster, or prefill the existing SMS broadcast. Replace bracketed offer prompts and review recipients; nothing sends until you confirm in the broadcast composer.' },
    { target: '#portalThemeSection', title: 'Style the customer portal', text: 'Choose the Christmas or New Year appearance manually, or assign holiday dates in Automatic mode. Preview the portal and save your choice.' },
    { target: '#updatesSection', title: 'Protect local data during upgrades', text: 'Before a newer app version starts, SYNTHNET attempts an encrypted local recovery snapshot. Make one or restore one from File in Desktop controls. Snapshots are tied to the same Windows user profile.' },
    { target: '#hotspotSection', title: 'Recover from Windows hotspot delays', text: 'After Windows Update, reconnect the uplink, wait briefly, and use Start hotspot again. Check the Windows tethering status and internet-gate message; never bypass a gate failure.' },
    { target: '#helpSection', title: 'Read the desktop policy and FAQs', text: 'The in-app privacy policy and operator agreement are drafts for owner and legal review, not a recorded acceptance. The FAQ covers local data, recovery, desktop controls, hotspot startup, festive messages, and this replayable tour.' },
    { target: '#bellBtn', title: 'Stay informed', text: 'The notification bell records important payment, device, outage, gate and update events. Use Replay tour beside the bell to see this tour again.' }
  ];
  let tourIndex = 0;
  let tourActive = false;
  let tourPositionTimers = [];
  let welcomeTimer = null;
  const prefersReducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  function showAdminWelcome() {
    const welcome = $('adminWelcome'); if (!welcome) return;
    clearTimeout(welcomeTimer); welcome.classList.remove('hidden', 'welcome-leaving');
    welcomeTimer = setTimeout(() => { welcome.classList.add('welcome-leaving'); setTimeout(() => { welcome.classList.add('hidden'); welcome.classList.remove('welcome-leaving'); }, 260); }, 5200);
  }
  function finishTour() {
    tourOverlay.classList.add('hidden');
    if (tourCard) tourCard.classList.add('hidden');
    if (tourSpotlight) tourSpotlight.classList.add('hidden');
    tourActive = false; tourPositionTimers.forEach(clearTimeout); tourPositionTimers = [];
    document.documentElement.classList.remove('tour-scroll-locked'); document.body.classList.remove('tour-scroll-locked');
    document.querySelectorAll('.tour-target').forEach((node) => node.classList.remove('tour-target'));
    try { localStorage.setItem(TOUR_COMPLETION_KEY, 'done'); } catch {}
    updateTourButton();
    showAdminWelcome();
  }
  function renderTourDots() {
    if (!tourDots) return;
    tourDots.replaceChildren();
    tourSteps.forEach((_, index) => {
      const dot = document.createElement('span');
      dot.className = 'tour-dot' + (index === tourIndex ? ' is-active' : index < tourIndex ? ' is-done' : '');
      tourDots.appendChild(dot);
    });
  }
  function showTourStep(index) {
    tourIndex = Math.max(0, Math.min(index, tourSteps.length - 1));
    const step = tourSteps[tourIndex];
    document.querySelectorAll('.tour-target').forEach((node) => node.classList.remove('tour-target'));
    const target = document.querySelector(step.target);
    if (target) { target.classList.add('tour-target'); alignTourTarget(target); }
    $('tourStep').textContent = `SYNTHNET v0.0.7 TOUR · ${tourIndex + 1} OF ${tourSteps.length}`;
    $('tourTitle').textContent = step.title; $('tourText').textContent = step.text;
    renderTourDots();
    $('tourBack').disabled = tourIndex === 0; $('tourBack').classList.toggle('opacity-40', tourIndex === 0);
    $('tourNext').textContent = tourIndex === tourSteps.length - 1 ? 'Finish tour' : 'Next';
    tourPositionTimers.forEach(clearTimeout); tourPositionTimers = [];
    const place = () => positionTourCard();
    requestAnimationFrame(() => requestAnimationFrame(place));
    [90, 260, 480].forEach((ms) => tourPositionTimers.push(setTimeout(place, ms)));
    if (tourCard) { try { tourCard.focus({ preventScroll: true }); } catch { tourCard.focus(); } }
  }
  function alignTourTarget(target) {
    const rect = target.getBoundingClientRect();
    const viewport = window.innerHeight;
    const height = Math.min(rect.height, viewport - 32);
    let top;
    if (height <= viewport - 32 - 320) top = Math.max(0, window.scrollY + rect.top - 92);
    else if (height <= viewport - 32) top = Math.max(0, window.scrollY + rect.top - Math.max(24, (viewport - height) / 2));
    else top = Math.max(0, window.scrollY + rect.top - 88);
    window.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
  function positionTourCard() {
    if (!tourActive) return;
    const card = $('tourCard'), target = document.querySelector(tourSteps[tourIndex].target);
    if (!card || !target) return;
    const rect = target.getBoundingClientRect(), gap = 18, margin = 16, cardRect = card.getBoundingClientRect();
    const below = rect.bottom + gap + cardRect.height <= window.innerHeight - margin;
    const top = below ? rect.bottom + gap : Math.max(margin, Math.min(window.innerHeight - margin - cardRect.height, rect.top - cardRect.height - gap));
    const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - cardRect.width / 2), Math.max(margin, window.innerWidth - cardRect.width - margin));
    const arrowLeft = Math.min(Math.max(22, rect.left + rect.width / 2 - left - 8), cardRect.width - 38);
    card.dataset.placement = below ? 'bottom' : 'top';
    card.style.setProperty('--arrow-left', `${arrowLeft}px`);
    card.style.top = `${top}px`; card.style.left = `${left}px`;
    if (tourSpotlight) {
      const pad = 7;
      const sTop = Math.max(4, rect.top - pad), sLeft = Math.max(4, rect.left - pad);
      const sRight = Math.min(window.innerWidth - 4, rect.right + pad), sBottom = Math.min(window.innerHeight - 4, rect.bottom + pad);
      tourSpotlight.style.top = `${sTop}px`; tourSpotlight.style.left = `${sLeft}px`;
      tourSpotlight.style.width = `${Math.max(24, sRight - sLeft)}px`; tourSpotlight.style.height = `${Math.max(24, sBottom - sTop)}px`;
    }
  }
  function startTour() {
    tourActive = true;
    document.documentElement.classList.add('tour-scroll-locked'); document.body.classList.add('tour-scroll-locked');
    tourOverlay.classList.remove('hidden');
    if (tourCard) tourCard.classList.remove('hidden');
    if (tourSpotlight) tourSpotlight.classList.remove('hidden');
    showTourStep(0);
  }
  function updateTourButton() {
    let completed = false; try { completed = localStorage.getItem(TOUR_COMPLETION_KEY) === 'done'; } catch {}
    $('tourBtn').textContent = completed ? 'Replay tour' : 'Start tour';
    $('tourBtn').setAttribute('aria-label', completed ? 'Replay the SYNTHNET operator tour' : 'Start the SYNTHNET operator tour');
  }
  updateTourButton();
  $('tourBtn').onclick = startTour;
  $('tourSkip').onclick = finishTour;
  $('tourBack').onclick = () => { if (tourIndex > 0) showTourStep(tourIndex - 1); };
  $('tourNext').onclick = () => tourIndex === tourSteps.length - 1 ? finishTour() : showTourStep(tourIndex + 1);
  document.addEventListener('keydown', (event) => {
    if (!tourActive) return;
    if (event.key === 'Escape') { event.preventDefault(); finishTour(); return; }
    const node = event.target instanceof Element ? event.target : null;
    const typing = node && node.closest('input, select, textarea');
    const control = node && node.closest('button, a');
    if (event.key === 'ArrowRight' && !typing) { event.preventDefault(); if (tourIndex < tourSteps.length - 1) showTourStep(tourIndex + 1); return; }
    if (event.key === 'ArrowLeft' && !typing) { event.preventDefault(); if (tourIndex > 0) showTourStep(tourIndex - 1); return; }
    if (event.key === 'Enter' && !typing && !control) { event.preventDefault(); if (tourIndex === tourSteps.length - 1) finishTour(); else showTourStep(tourIndex + 1); return; }
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key) && !typing && !control) event.preventDefault();
  });
  ['wheel', 'touchmove'].forEach((type) => document.addEventListener(type, (event) => {
    const node = event.target instanceof Element ? event.target : null;
    if (tourActive && !(node && node.closest('.tour-card'))) event.preventDefault();
  }, { passive: false }));
  window.addEventListener('resize', () => { if (!$('tourOverlay').classList.contains('hidden')) positionTourCard(); });

  /* ---------- Hotspot ---------- */
  function showHotspot(d, fill) {
    $('hState').textContent = d.state || 'unknown'; $('hSsid').textContent = d.ssid || '–';
    $('hClients').textContent = d.clients ?? '–'; $('statHot').textContent = d.state || '?';
    $('hMsg').textContent = d.ok ? (d.message === 'ok' ? '' : d.message) : '⚠ ' + d.message;
    if (fill && d.defaults) { $('hSsidIn').value = d.defaults.ssid; $('hPassIn').value = d.defaults.password; }
  }
  async function loadHotspot(fill) { try { showHotspot(await api('/hotspot'), fill); } catch (e) { $('hMsg').textContent = e.message; } }
  document.querySelectorAll('[data-hs]').forEach((b) => b.onclick = async () => {
    $('hMsg').textContent = 'Working… (can take ~10 seconds)';
    document.querySelectorAll('[data-hs]').forEach((x) => x.disabled = true);
    try { showHotspot(await api('/hotspot', { method: 'POST', body: { action: b.dataset.hs, ssid: $('hSsidIn').value.trim(), password: $('hPassIn').value } })); }
    catch (e) { $('hMsg').textContent = '⚠ ' + e.message; }
    finally { document.querySelectorAll('[data-hs]').forEach((x) => x.disabled = false); }
  });

  /* ---------- Gate + payments ---------- */
  function showGate(g) {
    const s = $('statGate'), r = $('gateReason');
    if (!g) return;
    s.textContent = g.active ? 'ON' : 'OFF';
    s.className = 'text-2xl font-extrabold ' + (g.active ? 'text-emerald-400' : 'text-rose-400');
    if (g.active) r.classList.add('hidden');
    else { r.textContent = 'Internet gate is OFF: unpaid devices can browse freely. ' + (g.reason || ''); r.classList.remove('hidden'); }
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

  async function loadUpdateStatus() {
    const state = $('updateState'), message = $('updateMessage'), open = $('updateOpenBtn');
    try {
      const d = await api('/update');
      $('installedVersion').textContent = `v${d.currentVersion}`;
      $('latestVersion').textContent = d.latest ? `v${d.latest.version}` : 'Unavailable';
      open.classList.toggle('hidden', !d.updateAvailable);
      if (d.updateAvailable) { state.textContent = 'UPDATE READY'; state.className = 'status-pill is-warn'; message.textContent = `${d.latest.name} is ready. Review the release notes and choose whether to download it; SYNTHNET will not update automatically. Your local settings and operator data are preserved during the update.`; open.onclick = () => window.open(d.releaseUrl, '_blank', 'noopener,noreferrer'); }
      else if (d.unavailable) { state.textContent = 'CHECK LATER'; state.className = 'status-pill is-checking'; message.textContent = d.message; }
      else { state.textContent = 'UP TO DATE'; state.className = 'status-pill is-good'; message.textContent = 'You are running the latest SYNTHNET release. We will keep checking when the dashboard opens.'; }
    } catch (e) { state.textContent = 'CHECK FAILED'; state.className = 'status-pill is-warn'; message.textContent = 'The update service could not be reached. Your dashboard and local data are safe; try again shortly.'; }
  }
  $('updateRefreshBtn').onclick = () => loadUpdateStatus();

  /* ---------- Portal content & prices ---------- */
  function fileToDataUrl(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }

  function tierRow(t) {
    const row = el('div', 'grid grid-cols-6 gap-1.5 items-center');
    const idIn = el('input', 'col-span-1 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono');
    idIn.value = t.id || ''; idIn.placeholder = 'id';
    if (t.id) { idIn.readOnly = true; idIn.className += ' opacity-60'; }
    const nameIn = el('input', 'col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); nameIn.value = t.name || ''; nameIn.placeholder = 'Name';
    const priceIn = el('input', 'rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); priceIn.type = 'number'; priceIn.value = t.priceKsh ?? ''; priceIn.placeholder = 'KSh';
    const minsIn = el('input', 'rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); minsIn.type = 'number'; minsIn.value = t.minutes ?? ''; minsIn.placeholder = 'Minutes';
    const delBtn = el('button', 'rounded-lg bg-rose-600/80 text-xs py-1.5', '✕'); delBtn.onclick = () => row.remove();
    row.append(idIn, nameIn, priceIn, minsIn, delBtn);
    const row2 = el('div', 'grid grid-cols-6 gap-1.5 items-center -mt-1');
    const noteIn = el('input', 'col-span-4 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); noteIn.value = t.note || ''; noteIn.placeholder = 'Note (e.g. "Unlimited data")';
    const badgeIn = el('input', 'col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs'); badgeIn.value = t.badge || ''; badgeIn.placeholder = 'Badge (e.g. "Standard")';
    row2.append(noteIn, badgeIn);
    row._get = () => ({ id: idIn.value.trim(), name: nameIn.value.trim(), priceKsh: +priceIn.value, minutes: +minsIn.value, note: noteIn.value.trim(), badge: badgeIn.value.trim() });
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
    const { theme, resolved, templates, images, imageFolder, today } = await api('/theme');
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
    $('imageFolder').textContent = imageFolder;
    $('imageRotationToggle').checked = theme.imageRotationEnabled === true;
    $('imageTodaySelect').replaceChildren(el('option', null, 'Automatic / no manual choice'));
    $('imageTodaySelect').firstElementChild.value = '';
    for (const image of images) {
      const option = el('option', null, image.filename);
      option.value = image.filename;
      $('imageTodaySelect').append(option);
    }
    const selectedToday = theme.imageOverrideDate === today ? theme.imageOverrideFile : '';
    $('imageTodaySelect').value = images.some((image) => image.filename === selectedToday) ? selectedToday : '';
    showImagePreview(resolved, images);
    if (resolved.customBackground) { $('curBg').src = resolved.backgroundUrl; $('curBg').classList.remove('hidden'); } else $('curBg').classList.add('hidden');
    if (!images.length) say2('imageRotationMsg', 'No background images found yet. Add PNG, JPG or WEBP files to the folder above, then refresh.', false);
    else say2('imageRotationMsg', `${images.length} image${images.length === 1 ? '' : 's'} available. ${resolved.libraryImage ? `Today's background: ${resolved.libraryImage}` : 'The existing theme or uploaded background is currently in use.'}`, true);
  }
  function showImagePreview(resolved, images) {
    const preview = $('imageTodayPreview');
    const selected = $('imageTodaySelect').value;
    const image = images.find((entry) => entry.filename === selected);
    const url = image ? image.url : (resolved.libraryImage ? resolved.backgroundUrl : '');
    if (url) { preview.src = url; preview.classList.remove('hidden'); }
    else { preview.removeAttribute('src'); preview.classList.add('hidden'); }
  }
  $('imageTodaySelect').onchange = async () => {
    const previewSelection = $('imageTodaySelect').value;
    const src = previewSelection ? `/theme-library/${encodeURIComponent(previewSelection)}?preview=${Date.now()}` : '';
    const preview = $('imageTodayPreview');
    if (src) { preview.src = src; preview.classList.remove('hidden'); }
    else {
      try { const { resolved, images } = await api('/theme'); showImagePreview(resolved, images); }
      catch (e) { say2('imageRotationMsg', e.message, false); }
    }
  };
  $('imageRefreshBtn').onclick = async () => {
    $('imageRefreshBtn').disabled = true;
    try { await loadTheme(); }
    catch (e) { say2('imageRotationMsg', e.message, false); }
    finally { $('imageRefreshBtn').disabled = false; }
  };
  $('imageRotationSaveBtn').onclick = async () => {
    const button = $('imageRotationSaveBtn');
    button.disabled = true;
    try {
      const d = await api('/theme', { method: 'POST', body: {
        imageRotationEnabled: $('imageRotationToggle').checked,
        imageOverrideFile: $('imageTodaySelect').value
      } });
      await loadTheme();
      const image = d.resolved.libraryImage;
      say2('imageRotationMsg', image ? `Saved. Today's background is ${image}.` : 'Saved. The existing uploaded background or theme remains in use.', true);
    } catch (e) { say2('imageRotationMsg', e.message, false); }
    finally { button.disabled = false; }
  };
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
        $('recoveryRegeneratedCopy').onclick = () => {
          try { navigator.clipboard.writeText(d.recoveryCode); } catch (e) {}
        };
      } catch (e) {
        message.className = 'text-sm min-h-[1.25rem] text-rose-400';
        message.textContent = e.message || 'Could not generate.';
      } finally {
        button.disabled = false;
      }
    });
  })();

  /* ---------- Mobile app mode: hide desktop-only controls ---------- */
  (function initMobileMode() {
    if (!window.SynthNative) return;
    const desktop = $('desktopSection');
    if (desktop) desktop.classList.add('hidden');
    document.body.classList.add('synth-mobile-app');
    // Android cannot start an internet-sharing hotspot by itself. Open the phone hotspot settings instead.
    const startBtn = document.querySelector('[data-hs="start"]');
    if (startBtn) {
      startBtn.onclick = async () => {
        if (window.SynthNative && window.SynthNative.openHotspotSettings) window.SynthNative.openHotspotSettings();
        const msg = $('hMsg');
        if (msg) msg.textContent = 'Opened hotspot settings. Turn on the phone hotspot there to share internet; clients then reach this portal.';
      };
    }
  })();

  /* ---------- Device controls (mobile) ---------- */
  (function initDeviceControls() {
    const native = window.SynthNative;
    const section = $('deviceSection');
    if (!native || !section) { if (section) section.classList.add('hidden'); return; }
    function refreshVpn() { $('vpnState').textContent = native.isVpnActive() ? 'on' : 'off'; }
    refreshVpn();
    $('vpnStartBtn').onclick = () => { native.startVpn(); setTimeout(refreshVpn, 1200); $('deviceMsg').textContent = 'Starting portal VPN…'; };
    $('vpnStopBtn').onclick = () => { native.stopVpn(); setTimeout(refreshVpn, 500); $('deviceMsg').textContent = 'Portal VPN stopped.'; };
    $('wifiSettingsBtn').onclick = () => { native.openWifiSettings(); };
    const hsBtn = $('hotspotSettingsBtn');
    if (hsBtn) hsBtn.onclick = () => { native.openHotspotSettings(); $('deviceMsg').textContent = 'Opened hotspot settings. Turn on the phone hotspot there to share internet.'; };
    setInterval(refreshVpn, 5000);
  })();

  /* ---------- Boot ---------- */
  async function start() {
    try { await api('/clients'); } catch (e) { return lock(e.message); }
    $('gate').classList.add('hidden'); $('app').classList.remove('hidden');
    await loadTiers(); loadClients(); loadVouchers(); loadHotspot(true); loadPayments().catch(() => {}); loadUpdateStatus();
    loadPortalContent().catch((e) => toast(e.message)); loadTheme().catch((e) => toast(e.message));
    SynthAdmin.onStart.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    try { if (localStorage.getItem(TOUR_COMPLETION_KEY) !== 'done') setTimeout(startTour, 700); } catch { setTimeout(startTour, 700); }
    timers.push(setInterval(() => { if (!document.hidden) loadClients().catch(() => {}); }, 5000));
    timers.push(setInterval(() => { if (!document.hidden) loadHotspot(false); }, 30000));
    timers.push(setInterval(() => { if (!document.hidden) loadPayments().catch(() => {}); }, 15000));
    timers.push(setInterval(() => { if (!document.hidden) loadUpdateStatus().catch(() => {}); }, 60000));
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
  refreshGate('');
})();
