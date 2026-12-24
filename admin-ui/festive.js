/* Seasonal operator greeting popup for the desktop dashboard.
   Shows a Christmas greeting (15-30 December) or a New Year greeting (31 December-7 January) when the operator
   opens the desktop app. It appears once per day and only after the dashboard unlocks, so the token gate is never
   covered. It waits for the first-run tour to finish first. Add ?festive=christmas, ?festive=newyear, or
   ?festive=off to the /admin URL to preview or hide it. All text is inserted with textContent (never innerHTML),
   so wording cannot inject markup. Plain ES5-style code to match the other dashboard scripts. */
(function (root) {
  'use strict';
  var STORAGE_KEY = 'synthnet.festive.v1';
  var CHRISTMAS_FROM = 15, CHRISTMAS_TO = 30, NEW_YEAR_TO = 7;
  var LIGHT_COLORS = ['#f87171', '#fbbf24', '#34d399', '#60a5fa'];
  var FW_COLORS = ['#fde68a', '#f472b6', '#67e8f9', '#c4b5fd', '#ffffff'];

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function newYearNumber(d) { return d.getMonth() === 0 ? d.getFullYear() : d.getFullYear() + 1; }

  /* Which celebration is in season right now, or null outside the festive window. */
  function resolveSeason(now) {
    var d = new Date(now == null ? Date.now() : now);
    var month = d.getMonth() + 1, day = d.getDate(), year = d.getFullYear();
    if (month === 12 && day >= CHRISTMAS_FROM && day <= CHRISTMAS_TO) return { id: 'christmas', year: year };
    if ((month === 12 && day === 31) || (month === 1 && day <= NEW_YEAR_TO)) return { id: 'newyear', year: newYearNumber(d) };
    return null;
  }

  function contentFor(season) {
    var id = typeof season === 'string' ? season : (season && season.id);
    var year = (season && season.year) || new Date().getFullYear();
    if (id === 'newyear') {
      return {
        id: 'newyear',
        eyebrow: 'A FRESH START \u00b7 ' + year,
        title: 'Happy New Year, Operator!',
        message: 'A new year brings new connections and new chances to grow. Thank you for building with SYNTHNET. We wish you a bright, healthy, and successful ' + year + '.',
        sign: 'With best wishes, the SYNTHNET team',
        cta: 'Continue to dashboard',
        foot: 'Heri ya Mwaka Mpya ' + year + ' \u00b7 Karibu mwaka mpya'
      };
    }
    return {
      id: 'christmas',
      eyebrow: 'SEASON\u2019S GREETINGS \u00b7 ' + year,
      title: 'Merry Christmas, Operator!',
      message: 'Thank you for keeping your community connected this year. May your Christmas be full of joy, peace, and warm moments with the people you love.',
      sign: 'Warm wishes from the SYNTHNET team',
      cta: 'Continue to dashboard',
      foot: 'Heri ya Krismasi na mwaka mpya wenye baraka'
    };
  }

  var CSS = '' +
    '.sf{position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;padding:1rem;overflow-y:auto;font-family:inherit}' +
    '.sf[hidden]{display:none}' +
    '.sf-bg{position:fixed;inset:0;background:rgba(2,6,23,.78);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);animation:sfFade .35s ease both}' +
    '.sf-particles{position:fixed;inset:0;overflow:hidden;pointer-events:none}' +
    '.sf-card{position:relative;isolation:isolate;width:100%;max-width:29rem;margin:auto;border-radius:2rem;padding:1.9rem 1.5rem 1.55rem;text-align:center;color:#f8fafc;overflow:hidden;' +
    'border:1px solid var(--border);background:linear-gradient(160deg,var(--bg1) 0%,var(--bg2) 55%,var(--bg3) 100%);' +
    'box-shadow:0 34px 90px -24px var(--glow),inset 0 1px 0 rgba(255,255,255,.16);animation:sfCardIn .6s cubic-bezier(.18,.9,.28,1.06) both}' +
    '.sf-card::before{content:"";position:absolute;z-index:-1;width:22rem;height:22rem;left:50%;top:-12rem;margin-left:-11rem;border-radius:50%;background:radial-gradient(circle,var(--halo),transparent 68%);pointer-events:none;animation:sfHalo 4.5s ease-in-out infinite alternate}' +
    '.sf-card::after{content:"";position:absolute;z-index:-1;inset:0;background:linear-gradient(115deg,transparent 30%,rgba(255,255,255,.10) 48%,transparent 66%);transform:translateX(-120%);animation:sfShine 7s ease-in-out 1.2s infinite;pointer-events:none}' +
    '.sf-card.sf-christmas{--border:rgba(253,230,138,.36);--bg1:#041c14;--bg2:#0c3b29;--bg3:#5b1620;--glow:rgba(16,185,129,.45);--halo:rgba(52,211,153,.30);--accent:#fcd34d;--accent2:#fca5a5;--cta-a:#fde68a;--cta-b:#f59e0b;--cta-ink:#2c1204}' +
    '.sf-card.sf-newyear{--border:rgba(196,181,253,.4);--bg1:#080b24;--bg2:#22124f;--bg3:#3b1d4f;--glow:rgba(139,92,246,.5);--halo:rgba(250,204,21,.24);--accent:#fde68a;--accent2:#f9a8d4;--cta-a:#fef3c7;--cta-b:#f59e0b;--cta-ink:#28123f}' +
    '.sf-close{position:absolute;top:.85rem;right:.85rem;z-index:2;display:grid;place-items:center;width:2.2rem;height:2.2rem;border-radius:9999px;border:1px solid rgba(255,255,255,.18);background:rgba(2,6,23,.38);color:#e2e8f0;font-size:1.15rem;line-height:1;cursor:pointer;transition:background .2s,transform .2s}' +
    '.sf-close:hover{background:rgba(255,255,255,.14);transform:rotate(90deg)}' +
    '.sf-close:focus-visible,.sf-cta:focus-visible{outline:2px solid #fde68a;outline-offset:3px}' +
    '.sf-lights{position:relative;display:flex;justify-content:center;gap:.55rem;height:1.1rem;margin:0 0 .35rem}' +
    '.sf-lights::before{content:"";position:absolute;left:8%;right:8%;top:0;height:1px;background:linear-gradient(90deg,transparent,rgba(253,230,138,.6),transparent)}' +
    '.sf-lights i{display:block;width:.5rem;height:.7rem;margin-top:.2rem;border-radius:0 0 9999px 9999px;background:var(--lc);box-shadow:0 0 12px var(--lc),0 0 4px var(--lc);transform-origin:50% 0;animation:sfBulb 1.9s ease-in-out infinite;animation-delay:var(--ld)}' +
    '.sf-art{position:relative;display:grid;place-items:center;min-height:8.4rem;margin:.35rem auto .2rem}' +
    '.sf-tree{width:8.6rem;height:8.6rem;filter:drop-shadow(0 14px 26px rgba(0,0,0,.45));animation:sfTreeSway 5s ease-in-out infinite}' +
    '.sf-tree .sf-glow{transform-origin:60px 18px;animation:sfGlowPulse 2.6s ease-in-out infinite alternate}' +
    '.sf-tree .sf-star{transform-origin:60px 16px;animation:sfStarSpin 5s ease-in-out infinite}' +
    '.sf-tree .sf-bulb{transform-box:fill-box;transform-origin:center;animation:sfBulbPulse 1.7s ease-in-out infinite;animation-delay:var(--bd,0s)}' +
    '.sf-year-wrap{position:relative;display:grid;place-items:center;width:13rem;height:8.2rem}' +
    '.sf-ring{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none}' +
    '.sf-ring i{position:absolute;width:.38rem;height:.38rem;border-radius:50%;background:var(--rc,#fde68a);box-shadow:0 0 10px var(--rc,#fde68a);opacity:0;animation:sfRingPop 2.6s ease-out infinite;animation-delay:var(--rd,0s)}' +
    '.sf-year{position:relative;font-size:4.1rem;line-height:1;font-weight:900;letter-spacing:-.05em;background:linear-gradient(180deg,#fff8dc 8%,#fcd34d 48%,#f472b6 100%);-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent;filter:drop-shadow(0 8px 24px rgba(250,204,21,.35));animation:sfYearIn .7s .15s cubic-bezier(.2,1.3,.4,1) both}' +
    '.sf-crown{position:absolute;top:-.35rem;left:50%;transform:translateX(-50%);font-size:1.5rem;filter:drop-shadow(0 0 12px rgba(253,230,138,.8));animation:sfTwinkle 1.8s ease-in-out infinite alternate}' +
    '@supports not ((-webkit-background-clip:text) or (background-clip:text)){.sf-year,.sf-title{color:#fff;-webkit-text-fill-color:currentColor}}' +
    '.sf-eyebrow{margin:.3rem 0 0;font-size:.68rem;font-weight:800;letter-spacing:.24em;text-transform:uppercase;color:var(--accent)}' +
    '.sf-title{margin:.35rem 0 0;font-size:clamp(1.7rem,6vw,2.25rem);line-height:1.08;font-weight:900;letter-spacing:-.02em;background:linear-gradient(100deg,#ffffff 15%,var(--accent) 55%,var(--accent2) 100%);-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent;filter:drop-shadow(0 6px 18px rgba(0,0,0,.25))}' +
    '.sf-msg{margin:.7rem auto 0;max-width:23rem;font-size:.92rem;line-height:1.6;color:#e2e8f0}' +
    '.sf-sign{margin:.65rem 0 0;font-size:.8rem;font-weight:700;color:var(--accent)}' +
    '.sf-cta{display:inline-flex;align-items:center;justify-content:center;gap:.45rem;margin-top:1.15rem;border:0;border-radius:9999px;padding:.85rem 1.7rem;font-size:.95rem;font-weight:900;color:var(--cta-ink);cursor:pointer;background:linear-gradient(135deg,var(--cta-a),var(--cta-b));box-shadow:0 14px 34px -12px rgba(250,204,21,.75),inset 0 1px 0 rgba(255,255,255,.55);transition:transform .18s,box-shadow .18s}' +
    '.sf-cta:hover{transform:translateY(-2px);box-shadow:0 18px 40px -12px rgba(250,204,21,.85),inset 0 1px 0 rgba(255,255,255,.55)}' +
    '.sf-cta:active{transform:scale(.98)}' +
    '.sf-foot{margin:.85rem 0 0;font-size:.7rem;letter-spacing:.04em;color:rgba(226,232,240,.68)}' +
    '.sf-snow{position:absolute;top:-10vh;border-radius:50%;background:#fff;opacity:0;box-shadow:0 0 6px rgba(255,255,255,.8);animation:sfFall linear infinite}' +
    '.sf-pstar{position:absolute;width:.22rem;height:.22rem;border-radius:50%;background:#fff;box-shadow:0 0 8px rgba(253,230,138,.9);animation:sfTwinkle ease-in-out infinite alternate}' +
    '.sf-fw{position:absolute;width:0;height:0}' +
    '.sf-fw i{position:absolute;left:0;top:0;width:.3rem;height:.3rem;margin:-.15rem;border-radius:50%;background:var(--c);box-shadow:0 0 8px var(--c);opacity:0;animation:sfFwRay 3.4s cubic-bezier(.15,.75,.3,1) infinite;animation-delay:var(--d)}' +
    '@keyframes sfFade{from{opacity:0}to{opacity:1}}' +
    '@keyframes sfCardIn{0%{opacity:0;transform:translateY(26px) scale(.94)}100%{opacity:1;transform:none}}' +
    '@keyframes sfHalo{from{opacity:.55;transform:scale(.94)}to{opacity:1;transform:scale(1.08)}}' +
    '@keyframes sfShine{0%,55%,100%{transform:translateX(-120%)}82%{transform:translateX(120%)}}' +
    '@keyframes sfBulb{0%,100%{opacity:.45;transform:scaleY(.86)}50%{opacity:1;transform:scaleY(1)}}' +
    '@keyframes sfBulbPulse{0%,100%{opacity:.55}50%{opacity:1}}' +
    '@keyframes sfTreeSway{0%,100%{transform:rotate(-1.6deg)}50%{transform:rotate(1.6deg)}}' +
    '@keyframes sfStarSpin{0%,100%{transform:rotate(0) scale(1)}50%{transform:rotate(12deg) scale(1.1)}}' +
    '@keyframes sfGlowPulse{from{opacity:.55}to{opacity:1}}' +
    '@keyframes sfYearIn{0%{opacity:0;transform:scale(.6) translateY(14px)}100%{opacity:1;transform:none}}' +
    '@keyframes sfTwinkle{from{opacity:.3}to{opacity:1}}' +
    '@keyframes sfRingPop{0%{opacity:0;transform:rotate(var(--a)) translateY(-2.1rem) scale(.4)}18%{opacity:1}75%{opacity:.9;transform:rotate(var(--a)) translateY(-3.5rem) scale(1)}100%{opacity:0;transform:rotate(var(--a)) translateY(-4rem) scale(.3)}}' +
    '@keyframes sfFall{0%{transform:translate3d(0,0,0) rotate(0);opacity:0}8%{opacity:.85}100%{transform:translate3d(var(--drift),122vh,0) rotate(320deg);opacity:.15}}' +
    '@keyframes sfFwRay{0%{opacity:0;transform:rotate(var(--a)) translateY(0) scale(.3)}8%{opacity:1}62%{opacity:.95;transform:rotate(var(--a)) translateY(calc(var(--dist) * -1)) scale(1)}100%{opacity:0;transform:rotate(var(--a)) translateY(calc(var(--dist) * -1)) scale(.25)}}' +
    'body[data-anim="off"] .sf *,body[data-anim="off"] .sf-card,body[data-anim="off"] .sf-bg,body[data-anim="off"] .sf-card::before,body[data-anim="off"] .sf-card::after{animation:none!important}' +
    '@media (prefers-reduced-motion:reduce){.sf *,.sf-card,.sf-bg,.sf-card::before,.sf-card::after,.sf-fw i{animation:none!important}.sf-particles{display:none}.sf-lights i{opacity:1}}' +
    '@media (max-width:420px){.sf-card{padding:1.5rem 1.1rem 1.25rem;border-radius:1.6rem}.sf-tree{width:7.4rem;height:7.4rem}.sf-year{font-size:3.5rem}}';

  var TREE_SVG = '' +
    '<svg class="sf-tree" viewBox="0 0 120 120" aria-hidden="true">' +
    '<defs>' +
    '<linearGradient id="sfTreeGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4ade80"/><stop offset="1" stop-color="#047857"/></linearGradient>' +
    '<linearGradient id="sfStarGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#f59e0b"/></linearGradient>' +
    '<radialGradient id="sfGlowGrad"><stop offset="0" stop-color="#fde68a" stop-opacity=".9"/><stop offset="1" stop-color="#fde68a" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    '<circle class="sf-glow" cx="60" cy="18" r="28" fill="url(#sfGlowGrad)"/>' +
    '<rect x="54" y="97" width="12" height="17" rx="2" fill="#78350f"/>' +
    '<path d="M60 22 L86 52 H72 L94 78 H78 L98 100 H22 L42 78 H26 L48 52 H34 Z" fill="url(#sfTreeGrad)" stroke="#065f46" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<circle class="sf-bulb" style="--bd:0s" cx="60" cy="45" r="3" fill="#fde047"/>' +
    '<circle class="sf-bulb" style="--bd:.25s" cx="50" cy="59" r="3" fill="#f87171"/>' +
    '<circle class="sf-bulb" style="--bd:.5s" cx="70" cy="59" r="3" fill="#7dd3fc"/>' +
    '<circle class="sf-bulb" style="--bd:.75s" cx="44" cy="76" r="3.2" fill="#fde047"/>' +
    '<circle class="sf-bulb" style="--bd:1s" cx="60" cy="73" r="3" fill="#f87171"/>' +
    '<circle class="sf-bulb" style="--bd:1.25s" cx="77" cy="77" r="3" fill="#a7f3d0"/>' +
    '<circle class="sf-bulb" style="--bd:.4s" cx="55" cy="91" r="3" fill="#fde047"/>' +
    '<circle class="sf-bulb" style="--bd:.9s" cx="69" cy="92" r="3" fill="#f87171"/>' +
    '<path class="sf-star" d="M60 4 l4.2 9 9.8 1.2 -7.2 6.8 1.8 9.8 -8.6 -4.8 -8.6 4.8 1.8 -9.8 -7.2 -6.8 9.8 -1.2z" fill="url(#sfStarGrad)" stroke="#fef3c7" stroke-width="1" stroke-linejoin="round"/>' +
    '</svg>';

  var container = null, overlay = null, particles = null, card = null, lastFocus = null, prevOverflow = '', open = false;

  function node(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function staticSvg(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstChild; }
  function rnd(i, seed) { var x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453; return x - Math.floor(x); }

  function addSnow() {
    for (var i = 0; i < 34; i++) {
      var f = node('span', 'sf-snow'), size = 2 + rnd(i, 2) * 4;
      f.style.left = (rnd(i, 1) * 100).toFixed(1) + '%';
      f.style.width = size.toFixed(1) + 'px'; f.style.height = size.toFixed(1) + 'px';
      f.style.animationDuration = (7 + rnd(i, 3) * 10).toFixed(1) + 's';
      f.style.animationDelay = '-' + (rnd(i, 4) * 16).toFixed(1) + 's';
      f.style.setProperty('--drift', ((-30 + rnd(i, 5) * 60).toFixed(0)) + 'px');
      f.style.opacity = (0.55 + rnd(i, 6) * 0.4).toFixed(2);
      particles.appendChild(f);
    }
  }

  function addNewYearSky() {
    for (var i = 0; i < 46; i++) {
      var s = node('span', 'sf-pstar'), size = 1.5 + rnd(i, 7) * 2.5;
      s.style.left = (rnd(i, 8) * 100).toFixed(1) + '%';
      s.style.top = (rnd(i, 9) * 82).toFixed(1) + '%';
      s.style.width = size.toFixed(1) + 'px'; s.style.height = size.toFixed(1) + 'px';
      s.style.animationDuration = (1.4 + rnd(i, 10) * 2.4).toFixed(1) + 's';
      s.style.animationDelay = '-' + (rnd(i, 11) * 3).toFixed(1) + 's';
      particles.appendChild(s);
    }
    var bursts = [[12, 20], [86, 24], [18, 74], [82, 72], [50, 12], [32, 44]];
    for (var b = 0; b < bursts.length; b++) {
      var burst = node('div', 'sf-fw');
      burst.style.left = bursts[b][0] + '%'; burst.style.top = bursts[b][1] + '%';
      var rays = 14, delay = (b * 0.55).toFixed(2) + 's';
      for (var r = 0; r < rays; r++) {
        var ray = node('i');
        ray.style.setProperty('--a', (Math.round((360 / rays) * r + rnd(r, b + 12) * 10)) + 'deg');
        ray.style.setProperty('--dist', (64 + rnd(r, b + 20) * 58).toFixed(0) + 'px');
        ray.style.setProperty('--c', FW_COLORS[(r + b) % FW_COLORS.length]);
        ray.style.setProperty('--d', delay);
        burst.appendChild(ray);
      }
      particles.appendChild(burst);
    }
  }

  function addLights(host) {
    var bar = node('div', 'sf-lights'); bar.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 11; i++) {
      var bulb = node('i');
      bulb.style.setProperty('--lc', LIGHT_COLORS[i % LIGHT_COLORS.length]);
      bulb.style.setProperty('--ld', (i * 0.16).toFixed(2) + 's');
      bar.appendChild(bulb);
    }
    host.appendChild(bar);
  }

  function addTreeArt(host) {
    var wrap = node('div', 'sf-art'); wrap.appendChild(staticSvg(TREE_SVG)); host.appendChild(wrap);
  }

  function addYearArt(host, year) {
    var wrap = node('div', 'sf-art'), holder = node('div', 'sf-year-wrap');
    var crown = node('span', 'sf-crown', '\u2726'); crown.setAttribute('aria-hidden', 'true'); holder.appendChild(crown);
    var ring = node('div', 'sf-ring'); ring.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 12; i++) {
      var dot = node('i');
      dot.style.setProperty('--a', (i * 30) + 'deg');
      dot.style.setProperty('--rd', (i * 0.08).toFixed(2) + 's');
      dot.style.setProperty('--rc', FW_COLORS[i % FW_COLORS.length]);
      ring.appendChild(dot);
    }
    holder.appendChild(ring);
    var label = node('div', 'sf-year', String(year)); label.setAttribute('aria-label', 'Year ' + year); holder.appendChild(label);
    wrap.appendChild(holder); host.appendChild(wrap);
  }

  function ensure() {
    if (overlay) return;
    var style = document.createElement('style'); style.id = 'sfStyles'; style.textContent = CSS; document.head.appendChild(style);
    overlay = node('div', 'sf'); overlay.hidden = true; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'sfTitle');
    overlay.appendChild(node('div', 'sf-bg'));
    particles = node('div', 'sf-particles'); particles.setAttribute('aria-hidden', 'true'); overlay.appendChild(particles);
    card = node('div', 'sf-card'); overlay.appendChild(card);
    container = overlay;
    overlay.addEventListener('click', function (e) { if (e.target === overlay || (e.target.classList && e.target.classList.contains('sf-bg'))) api.close(); });
    document.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape') { e.preventDefault(); api.close(); return; }
      if (e.key !== 'Tab') return;
      var focusable = card.querySelectorAll('button');
      if (!focusable.length) return;
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.body.appendChild(overlay);
  }

  function seenToday() { try { return localStorage.getItem(STORAGE_KEY) === dayKey(); } catch (e) { return false; } }
  function markSeen() { try { localStorage.setItem(STORAGE_KEY, dayKey()); } catch (e) { /* storage can be unavailable */ } }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    resolveSeason: resolveSeason,
    contentFor: contentFor,
    dayKey: dayKey,
    isOpen: function () { return open; },
    show: function (season, opts) {
      opts = opts || {};
      if (typeof season === 'string') season = { id: season, year: season === 'newyear' ? newYearNumber(new Date()) : new Date().getFullYear() };
      if (!season || (season.id !== 'christmas' && season.id !== 'newyear')) return false;
      if (open) return true;
      ensure();
      var content = contentFor(season);
      particles.replaceChildren ? particles.replaceChildren() : (particles.innerHTML = '');
      card.replaceChildren ? card.replaceChildren() : (card.innerHTML = '');
      card.className = 'sf-card sf-' + season.id;
      var close = node('button', 'sf-close', '\u00d7'); close.type = 'button'; close.setAttribute('aria-label', 'Close greeting'); close.onclick = api.close; card.appendChild(close);
      if (season.id === 'christmas') { addLights(card); addSnow(); addTreeArt(card); }
      else { addYearArt(card, season.year); addNewYearSky(); }
      card.appendChild(node('p', 'sf-eyebrow', content.eyebrow));
      card.appendChild(node('h2', 'sf-title', content.title)); card.lastChild.id = 'sfTitle';
      card.appendChild(node('p', 'sf-msg', content.message));
      card.appendChild(node('p', 'sf-sign', content.sign));
      var cta = node('button', 'sf-cta', content.cta); cta.type = 'button'; cta.onclick = api.close; card.appendChild(cta);
      card.appendChild(node('p', 'sf-foot', content.foot));
      var welcome = document.getElementById('adminWelcome'); if (welcome) welcome.classList.add('hidden');
      lastFocus = document.activeElement; prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      overlay.hidden = false; open = true;
      if (!opts.preview) markSeen();
      setTimeout(function () { try { cta.focus(); } catch (e) {} }, 420);
      return true;
    },
    close: function () {
      if (!open || !overlay) return;
      open = false; overlay.hidden = true; document.body.style.overflow = prevOverflow;
      try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) {}
    }
  };

  function forcedSeason() {
    try {
      var value = (new URLSearchParams(location.search).get('festive') || '').toLowerCase();
      if (value === 'off') return { off: true };
      if (value === 'christmas' || value === 'newyear') return { season: { id: value, year: value === 'newyear' ? newYearNumber(new Date()) : new Date().getFullYear() }, preview: true };
    } catch (e) { /* old browsers: no preview query */ }
    return null;
  }

  function boot() {
    var forced = forcedSeason();
    if (forced && forced.off) return;
    var app = document.getElementById('app');
    if (app && app.classList.contains('hidden')) return;
    var season = forced ? forced.season : resolveSeason(Date.now());
    if (!season) return;
    if (!forced && seenToday()) return;
    api.show(season, { preview: !!(forced && forced.preview) });
  }

  function waitForTour() {
    var tries = 0;
    (function check() {
      var tour = document.getElementById('tourOverlay');
      if (tour && !tour.classList.contains('hidden') && tries < 900) { tries++; setTimeout(check, 800); return; }
      boot();
    })();
  }

  function onStart() { setTimeout(waitForTour, 1100); }

  if (typeof document !== 'undefined') {
    /* The dashboard can finish unlocking before this script loads (local API is fast), so run now if it is
       already visible; otherwise wait for the next onStart (first unlock or a later unlock after lock). */
    if (root.SynthAdmin && Array.isArray(root.SynthAdmin.onStart)) root.SynthAdmin.onStart.push(onStart);
    var currentApp = document.getElementById('app');
    if (currentApp && !currentApp.classList.contains('hidden')) onStart();
  }

  root.SynthFestive = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
