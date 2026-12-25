'use strict';
(() => {
  const rail = document.querySelector('.dashboard-rail');
  if (!rail) return;
  const links = [...rail.querySelectorAll('[data-dashboard-link]')];
  const targets = links.map((link) => document.querySelector(link.getAttribute('href'))).filter(Boolean);
  const markActive = (id) => {
    for (const link of links) {
      const active = link.getAttribute('href') === `#${id}`;
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };
  for (const link of links) {
    link.addEventListener('click', () => markActive(link.getAttribute('href').slice(1)));
  }
  if ('IntersectionObserver' in window) {
    const visible = new Map();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.set(entry.target.id, entry.target.getBoundingClientRect().top);
        else visible.delete(entry.target.id);
      }
      const top = [...visible.entries()].sort((a, b) => Math.abs(a[1] - 110) - Math.abs(b[1] - 110))[0];
      if (top) markActive(top[0]);
    }, { rootMargin: '-12% 0px -68% 0px', threshold: [0, .15, .4] });
    for (const target of targets) observer.observe(target);
  }
  const hashTarget = location.hash && document.querySelector(location.hash);
  if (hashTarget && links.some((link) => link.getAttribute('href') === location.hash)) markActive(hashTarget.id);
  else if (links[0]) markActive(links[0].getAttribute('href').slice(1));
})();
