/* Seasonal website greeting and festive theme.
   Runs in the same order as the desktop app: Christmas (15-25 December), Boxing Day (26 December),
   New Year countdown (27-31 December), then New Year (1-21 January, three weeks). During a season the
   page gets a matching theme and snowfall or starlight, plus one popup per day after the release
   announcement is closed. Add ?festive=christmas, boxing, countdown, newyear, or off to any public
   page URL to preview a season or turn the feature off. All text is set with textContent, so wording
   cannot inject markup. Plain ES5-style code to match the other website scripts. */
(function (root) {
  'use strict';
  var STORAGE_KEY = 'synthnet.festive.v1';
  var CHRISTMAS_FROM = 15, CHRISTMAS_TO = 25, BOXING_DAY = 26, COUNTDOWN_FROM = 27, NEW_YEAR_TO = 21;
  var SEASON_IDS = { christmas: 1, boxing: 1, countdown: 1, newyear: 1 };
  var LIGHT_COLORS = ['#f87171', '#fbbf24', '#34d399', '#60a5fa'];
  var CONFETTI_COLORS = ['#fde68a', '#f87171', '#34d399', '#fca5a5', '#ffffff', '#fbbf24'];
  var FW_COLORS = ['#fde68a', '#f472b6', '#67e8f9', '#c4b5fd', '#ffffff'];

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function newYearNumber(d) { return d.getMonth() === 0 ? d.getFullYear() : d.getFullYear() + 1; }
  function seasonFor(id, d) {
    d = d || new Date();
    if (id === 'newyear' || id === 'countdown') return { id: id, year: newYearNumber(d) };
    return { id: id, year: d.getFullYear() };
  }

  /* The celebration in season right now, or null outside the festive window. */
  function resolveSeason(now) {
    var d = new Date(now == null ? Date.now() : now);
    var month = d.getMonth() + 1, day = d.getDate(), year = d.getFullYear();
    if (month === 12) {
      if (day >= CHRISTMAS_FROM && day <= CHRISTMAS_TO) return { id: 'christmas', year: year };
      if (day === BOXING_DAY) return { id: 'boxing', year: year };
      if (day >= COUNTDOWN_FROM) return { id: 'countdown', year: year + 1 };
    }
    if (month === 1 && day <= NEW_YEAR_TO) return { id: 'newyear', year: year };
    return null;
  }

  function contentFor(season) {
    var id = typeof season === 'string' ? season : (season && season.id);
    var year = (season && season.year) || new Date().getFullYear();
    if (id === 'boxing') {
      return {
        id: 'boxing',
        eyebrow: 'BOXING DAY \u00b7 26 DECEMBER ' + year,
        title: 'Happy Boxing Day!',
        message: 'After the joy of Christmas, today is for rest, sharing, and giving back. Thank you for keeping your community connected. Enjoy the holiday with family and friends.',
        sign: 'Warm wishes from the SYNTHNET team',
        cta: 'Continue to SYNTHNET',
        stamp: '26 DEC',
        foot: 'Heri ya Siku ya Ndondi \u00b7 26 Desemba ' + year
      };
    }
    if (id === 'countdown') {
      return {
        id: 'countdown',
        eyebrow: 'COUNTDOWN TO ' + year,
        title: 'New Year is almost here!',
        message: (year - 1) + ' is almost complete. Celebrate what you built this year, and get ready for new connections and new chances in ' + year + '.',
        sign: 'See you in ' + year + ' \u2014 the SYNTHNET team',
        cta: 'Continue to SYNTHNET',
        stamp: '31 DEC',
        foot: 'Heri ya Mwaka Mpya ' + year + ' \u00b7 Karibu mwaka mpya'
      };
    }
    if (id === 'newyear') {
      return {
        id: 'newyear',
        eyebrow: 'A FRESH START \u00b7 ' + year,
        title: 'Happy New Year!',
        message: 'A new year brings new connections and new chances to grow. Thank you for building with SYNTHNET. We wish you a bright, healthy, and successful ' + year + '.',
        sign: 'With best wishes, the SYNTHNET team',
        cta: 'Continue to SYNTHNET',
        stamp: '01 JAN',
        foot: 'Heri ya Mwaka Mpya ' + year + ' \u00b7 Karibu mwaka mpya'
      };
    }
    return {
      id: 'christmas',
      eyebrow: 'SEASON\u2019S GREETINGS \u00b7 ' + year,
      title: 'Merry Christmas!',
      message: 'Thank you for being part of the SYNTHNET journey this year. May your Christmas be full of joy, peace, and warm moments with the people you love.',
      sign: 'Warm wishes from the SYNTHNET team',
      cta: 'Continue to SYNTHNET',
      stamp: '25 DEC',
      foot: 'Heri ya Krismasi na mwaka mpya wenye baraka'
    };
  }

  var TREE_SVG = '' +
    '<svg class="wf-tree" viewBox="0 0 120 120" aria-hidden="true">' +
    '<defs>' +
    '<linearGradient id="wfTreeGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4ade80"/><stop offset="1" stop-color="#047857"/></linearGradient>' +
    '<linearGradient id="wfStarGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#f59e0b"/></linearGradient>' +
    '<radialGradient id="wfGlowGrad"><stop offset="0" stop-color="#fde68a" stop-opacity=".9"/><stop offset="1" stop-color="#fde68a" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    '<circle class="wf-glow" cx="60" cy="18" r="28" fill="url(#wfGlowGrad)"/>' +
    '<rect x="54" y="97" width="12" height="17" rx="2" fill="#78350f"/>' +
    '<path d="M60 22 L86 52 H72 L94 78 H78 L98 100 H22 L42 78 H26 L48 52 H34 Z" fill="url(#wfTreeGrad)" stroke="#065f46" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<circle class="wf-bulb wf-bd-0" cx="60" cy="45" r="3" fill="#fde047"/>' +
    '<circle class="wf-bulb wf-bd-1" cx="50" cy="59" r="3" fill="#f87171"/>' +
    '<circle class="wf-bulb wf-bd-2" cx="70" cy="59" r="3" fill="#7dd3fc"/>' +
    '<circle class="wf-bulb wf-bd-3" cx="44" cy="76" r="3.2" fill="#fde047"/>' +
    '<circle class="wf-bulb wf-bd-4" cx="60" cy="73" r="3" fill="#f87171"/>' +
    '<circle class="wf-bulb wf-bd-5" cx="77" cy="77" r="3" fill="#a7f3d0"/>' +
    '<circle class="wf-bulb wf-bd-6" cx="55" cy="91" r="3" fill="#fde047"/>' +
    '<circle class="wf-bulb wf-bd-7" cx="69" cy="92" r="3" fill="#f87171"/>' +
    '<path class="wf-star" d="M60 4 l4.2 9 9.8 1.2 -7.2 6.8 1.8 9.8 -8.6 -4.8 -8.6 4.8 1.8 -9.8 -7.2 -6.8 9.8 -1.2z" fill="url(#wfStarGrad)" stroke="#fef3c7" stroke-width="1" stroke-linejoin="round"/>' +
    '</svg>';

  var GIFT_SVG = '' +
    '<svg class="wf-gifts-svg" viewBox="0 0 150 124" aria-hidden="true">' +
    '<defs>' +
    '<linearGradient id="wfGiftRed" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ef4444"/><stop offset="1" stop-color="#991b1b"/></linearGradient>' +
    '<linearGradient id="wfGiftGreen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#047857"/></linearGradient>' +
    '<linearGradient id="wfGiftBlue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#0369a1"/></linearGradient>' +
    '<linearGradient id="wfGiftGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#f59e0b"/></linearGradient>' +
    '<linearGradient id="wfGiftLid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f87171"/><stop offset="1" stop-color="#b91c1c"/></linearGradient>' +
    '<radialGradient id="wfGiftGlow"><stop offset="0" stop-color="#fde68a" stop-opacity=".75"/><stop offset="1" stop-color="#fde68a" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    '<circle cx="78" cy="52" r="52" fill="url(#wfGiftGlow)"/>' +
    '<g class="wf-gift wf-g1">' +
    '<rect x="8" y="84" width="38" height="30" rx="4" fill="url(#wfGiftGreen)"/>' +
    '<rect x="5" y="77" width="44" height="12" rx="3" fill="#10b981"/>' +
    '<rect x="23" y="77" width="8" height="37" fill="url(#wfGiftGold)"/>' +
    '<path d="M27 77 C17 63 7 68 12 76 C15 80 22 79 27 77 Z M27 77 C37 63 47 68 42 76 C39 80 32 79 27 77 Z" fill="url(#wfGiftGold)"/>' +
    '</g>' +
    '<g class="wf-gift wf-g2">' +
    '<rect x="104" y="88" width="36" height="26" rx="4" fill="url(#wfGiftBlue)"/>' +
    '<rect x="101" y="81" width="42" height="12" rx="3" fill="#0ea5e9"/>' +
    '<rect x="118" y="81" width="8" height="33" fill="url(#wfGiftGold)"/>' +
    '<path d="M122 81 C113 69 104 73 108 80 C111 84 117 83 122 81 Z M122 81 C131 69 140 73 136 80 C133 84 127 83 122 81 Z" fill="url(#wfGiftGold)"/>' +
    '</g>' +
    '<g class="wf-gift wf-g0">' +
    '<rect x="44" y="58" width="62" height="56" rx="6" fill="url(#wfGiftRed)"/>' +
    '<rect x="38" y="45" width="74" height="18" rx="5" fill="url(#wfGiftLid)"/>' +
    '<rect x="66" y="45" width="18" height="69" fill="url(#wfGiftGold)"/>' +
    '<path d="M75 45 C60 18 36 24 46 40 C51 48 64 47 75 45 Z M75 45 C90 18 114 24 104 40 C99 48 86 47 75 45 Z" fill="url(#wfGiftGold)"/>' +
    '<circle cx="75" cy="45" r="6" fill="#f59e0b"/>' +
    '</g>' +
    '<path class="wf-gspark wf-s1" d="M26 34 l2.4 5.2 5.2 2.4 -5.2 2.4 -2.4 5.2 -2.4 -5.2 -5.2 -2.4 5.2 -2.4z" fill="#fef3c7"/>' +
    '<path class="wf-gspark wf-s2" d="M126 36 l2 4.4 4.4 2 -4.4 2 -2 4.4 -2 -4.4 -4.4 -2 4.4 -2z" fill="#fde68a"/>' +
    '<path class="wf-gspark wf-s3" d="M75 12 l1.8 4 4 1.8 -4 1.8 -1.8 4 -1.8 -4 -4 -1.8 4 -1.8z" fill="#fff7d6"/>' +
    '</svg>';

  var overlay = null, particles = null, card = null, lastFocus = null, open = false, countdownTimer = null;
  var sky = null;

  function node(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function staticSvg(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstChild; }
  function rnd(i, seed) { var x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453; return x - Math.floor(x); }
  function isSmall() { return typeof window !== 'undefined' && window.innerWidth < 600; }

  function addSnow(host) {
    var count = isSmall() ? 18 : 34;
    for (var i = 0; i < count; i++) {
      var f = node('span', 'wf-snow'), size = 2 + rnd(i, 2) * 4;
      f.style.left = (rnd(i, 1) * 100).toFixed(1) + '%';
      f.style.width = size.toFixed(1) + 'px'; f.style.height = size.toFixed(1) + 'px';
      f.style.animationDuration = (7 + rnd(i, 3) * 10).toFixed(1) + 's';
      f.style.animationDelay = '-' + (rnd(i, 4) * 16).toFixed(1) + 's';
      f.style.setProperty('--drift', ((-30 + rnd(i, 5) * 60).toFixed(0)) + 'px');
      f.style.opacity = (0.45 + rnd(i, 6) * 0.4).toFixed(2);
      host.appendChild(f);
    }
  }

  function addNewYearSky(host) {
    for (var i = 0; i < (isSmall() ? 26 : 46); i++) {
      var s = node('span', 'wf-pstar'), size = 1.5 + rnd(i, 7) * 2.5;
      s.style.left = (rnd(i, 8) * 100).toFixed(1) + '%';
      s.style.top = (rnd(i, 9) * 82).toFixed(1) + '%';
      s.style.width = size.toFixed(1) + 'px'; s.style.height = size.toFixed(1) + 'px';
      s.style.animationDuration = (1.4 + rnd(i, 10) * 2.4).toFixed(1) + 's';
      s.style.animationDelay = '-' + (rnd(i, 11) * 3).toFixed(1) + 's';
      host.appendChild(s);
    }
    var bursts = isSmall() ? [[14, 22], [84, 28], [50, 14]] : [[12, 20], [86, 24], [18, 74], [82, 72], [50, 12], [32, 44]];
    for (var b = 0; b < bursts.length; b++) {
      var burst = node('div', 'wf-fw');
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
      host.appendChild(burst);
    }
  }

  function addConfetti(host) {
    for (var i = 0; i < (isSmall() ? 16 : 30); i++) {
      var c = node('span', 'wf-confetti'), w = 4 + rnd(i, 14) * 3, h = 7 + rnd(i, 15) * 6;
      c.style.left = (rnd(i, 16) * 100).toFixed(1) + '%';
      c.style.width = w.toFixed(1) + 'px'; c.style.height = h.toFixed(1) + 'px';
      c.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      c.style.animationDuration = (6.5 + rnd(i, 17) * 6).toFixed(1) + 's';
      c.style.animationDelay = '-' + (rnd(i, 18) * 13).toFixed(1) + 's';
      c.style.setProperty('--drift', ((-36 + rnd(i, 19) * 72).toFixed(0)) + 'px');
      c.style.opacity = (0.6 + rnd(i, 20) * 0.3).toFixed(2);
      host.appendChild(c);
    }
  }

  function stopCountdown() { if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; } }
  function countdownParts(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
  }
  function buildCountdown(year) {
    var wrap = node('div', 'wf-count');
    wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', 'Countdown to ' + year);
    var units = [['d', 'DAYS'], ['h', 'HRS'], ['m', 'MIN'], ['s', 'SEC']], refs = {};
    for (var i = 0; i < units.length; i++) {
      var box = node('div'), label = node('span', null, units[i][1]);
      refs[units[i][0]] = node('b', null, '00');
      box.appendChild(refs[units[i][0]]); box.appendChild(label); wrap.appendChild(box);
    }
    var end = new Date(year, 0, 1, 0, 0, 0).getTime();
    function tick() {
      var p = countdownParts(end - Date.now());
      refs.d.textContent = pad2(p.d); refs.h.textContent = pad2(p.h); refs.m.textContent = pad2(p.m); refs.s.textContent = pad2(p.s);
    }
    tick(); countdownTimer = setInterval(tick, 1000);
    return wrap;
  }

  /* Bulbs hang on a sagging wire: the middle bulbs sit lower than the outer ones. */
  function addLights(host) {
    var count = 9;
    var bar = node('div', 'wf-lights'); bar.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < count; i++) {
      var bulb = node('i'), f = i / (count - 1);
      bulb.style.setProperty('--lc', LIGHT_COLORS[i % LIGHT_COLORS.length]);
      bulb.style.setProperty('--ld', (i * 0.16).toFixed(2) + 's');
      bulb.style.setProperty('--drop', Math.round(Math.sin(Math.PI * f) * 16) + 'px');
      bulb.style.left = (5 + f * 90).toFixed(1) + '%';
      bar.appendChild(bulb);
    }
    host.appendChild(bar);
  }

  function addYearArt(host, year) {
    var wrap = node('div', 'wf-art'), holder = node('div', 'wf-year-wrap');
    var crown = node('span', 'wf-crown', '\u2726'); crown.setAttribute('aria-hidden', 'true'); holder.appendChild(crown);
    var ring = node('div', 'wf-ring'); ring.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 12; i++) {
      var dot = node('i');
      dot.style.setProperty('--a', (i * 30) + 'deg');
      dot.style.setProperty('--rd', (i * 0.08).toFixed(2) + 's');
      dot.style.setProperty('--rc', FW_COLORS[i % FW_COLORS.length]);
      ring.appendChild(dot);
    }
    holder.appendChild(ring);
    var label = node('div', 'wf-year', String(year)); label.setAttribute('aria-label', 'Year ' + year); holder.appendChild(label);
    wrap.appendChild(holder); host.appendChild(wrap);
  }

  function ensure() {
    if (overlay) return;
    overlay = node('div', 'wf'); overlay.hidden = true; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'wfTitle');
    overlay.appendChild(node('div', 'wf-bg'));
    particles = node('div', 'wf-particles'); particles.setAttribute('aria-hidden', 'true'); overlay.appendChild(particles);
    card = node('div', 'wf-card'); overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay || (e.target.classList && e.target.classList.contains('wf-bg'))) api.close(); });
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

  /* Site-wide theme layer: snowfall for Christmas, confetti for Boxing Day, stars and fireworks for New Year. */
  function applyTheme(season) {
    var docEl = document.documentElement;
    if (sky && sky.parentNode) sky.parentNode.removeChild(sky);
    sky = null;
    if (!season || !SEASON_IDS[season.id]) { docEl.removeAttribute('data-season'); return; }
    docEl.setAttribute('data-season', season.id);
    docEl.setAttribute('data-season-year', String(season.year));
    sky = node('div', 'wf-sky'); sky.setAttribute('aria-hidden', 'true');
    if (season.id === 'christmas') addSnow(sky);
    else if (season.id === 'boxing') addConfetti(sky);
    else addNewYearSky(sky);
    document.body.appendChild(sky);
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    resolveSeason: resolveSeason,
    contentFor: contentFor,
    dayKey: dayKey,
    isOpen: function () { return open; },
    show: function (season, opts) {
      opts = opts || {};
      if (typeof season === 'string') season = seasonFor(season, new Date());
      if (!season || !SEASON_IDS[season.id]) return false;
      if (open) return true;
      ensure();
      stopCountdown();
      var content = contentFor(season);
      particles.replaceChildren ? particles.replaceChildren() : (particles.innerHTML = '');
      card.replaceChildren ? card.replaceChildren() : (card.innerHTML = '');
      card.className = 'wf-card wf-' + season.id;
      var close = node('button', 'wf-close', '\u00d7'); close.type = 'button'; close.setAttribute('aria-label', 'Close greeting'); close.onclick = api.close; card.appendChild(close);
      /* Website postcard: art panel on the left (top on phones), message panel on the right. */
      var artPane = node('div', 'wf-art-pane');
      if (season.id === 'christmas') {
        addLights(artPane);
        var treeWrap = node('div', 'wf-art'); treeWrap.appendChild(staticSvg(TREE_SVG)); artPane.appendChild(treeWrap);
        addSnow(particles);
      } else if (season.id === 'boxing') {
        var giftWrap = node('div', 'wf-art wf-gift-art'); giftWrap.appendChild(staticSvg(GIFT_SVG)); artPane.appendChild(giftWrap);
        addConfetti(particles);
      } else {
        addYearArt(artPane, season.year);
        addNewYearSky(particles);
      }
      var stamp = node('span', 'wf-stamp', content.stamp); stamp.setAttribute('aria-hidden', 'true'); artPane.appendChild(stamp);
      var copy = node('div', 'wf-copy');
      card.appendChild(artPane); card.appendChild(copy);
      copy.appendChild(node('p', 'wf-eyebrow', content.eyebrow));
      var title = node('h2', 'wf-title', content.title); title.id = 'wfTitle'; copy.appendChild(title);
      copy.appendChild(node('p', 'wf-msg', content.message));
      if (season.id === 'countdown') copy.appendChild(buildCountdown(season.year));
      copy.appendChild(node('p', 'wf-sign', content.sign));
      var cta = node('button', 'wf-cta', content.cta); cta.type = 'button'; cta.onclick = api.close; copy.appendChild(cta);
      copy.appendChild(node('p', 'wf-foot', content.foot));
      lastFocus = document.activeElement;
      document.body.classList.add('wf-open');
      overlay.hidden = false; open = true;
      if (!opts.preview) markSeen();
      setTimeout(function () { try { cta.focus(); } catch (e) {} }, 420);
      return true;
    },
    close: function () {
      if (!open || !overlay) return;
      stopCountdown();
      open = false; overlay.hidden = true; document.body.classList.remove('wf-open');
      try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) {}
    }
  };

  function forcedSeason() {
    try {
      var value = (new URLSearchParams(root.location.search).get('festive') || '').toLowerCase();
      if (value === 'off') return { off: true };
      if (SEASON_IDS[value]) return { season: seasonFor(value, new Date()), preview: true };
    } catch (e) { /* old browsers: no preview query */ }
    return null;
  }

  function releaseOpen() {
    var el = document.getElementById('release-announcement');
    return !!(el && !el.hidden);
  }

  function boot() {
    if (typeof document === 'undefined') return;
    var forced = forcedSeason();
    if (forced && forced.off) { applyTheme(null); return; }
    var season = forced ? forced.season : resolveSeason(Date.now());
    if (!season) { applyTheme(null); return; }
    applyTheme(season);
    if (!forced && seenToday()) return;
    if (forced && forced.preview) { setTimeout(function () { api.show(season, { preview: true }); }, 500); return; }
    var hasReleasePopup = !!document.getElementById('release-announcement');
    function tryShow() {
      if (releaseOpen()) { setTimeout(tryShow, 700); return; }
      api.show(season, { preview: !!(forced && forced.preview) });
    }
    /* The homepage release announcement loads from the live API. Give it time to open first, then wait
       until the visitor closes it before showing the seasonal greeting. Other pages show after a short beat. */
    setTimeout(tryShow, hasReleasePopup ? 2600 : 900);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  root.SynthFestive = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
