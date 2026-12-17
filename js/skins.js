// Skins: how the app looks and moves. Picked in Settings, kept on this phone (not in backups).
//  default  - the usual dark look
//  glass    - liquid glass over a one-hour nature film (Waterfalls of the World), light that follows your finger
//  aurora   - slow animated northern-lights sky, cards rise in one by one, numbers count up
//  neon     - dark neon: cards tilt toward your finger, glow trails, tap ripples
//  dither   - 1-bit paper and ink, ordered dithering, stepped pixel motion
//  sunset   - warm paper-cut layers drifting at different speeds as you scroll
(function () {
  const KEY = 'budget.skin';
  const SKINS = [
    { id: 'default', name: 'Default' },
    { id: 'glass', name: 'Liquid glass (nature film)' },
    { id: 'aurora', name: 'Aurora (animated)' },
    { id: 'neon', name: 'Neon (interactive)' },
    { id: 'dither', name: 'Dithered (1-bit)' },
    { id: 'sunset', name: 'Sunset layers (parallax)' },
  ];
  // "Waterfalls of the World", a one-hour nature relaxation film by David Huting (Nature Relaxation), muted and looped
  const FILM = 'jO-EBdHu5Yw';
  const reduce = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cur = 'default', bg = null, obs = null;

  function get() { try { return localStorage.getItem(KEY) || 'default'; } catch (e) { return 'default'; } }

  function background(id) {
    if (!bg) { bg = document.createElement('div'); bg.id = 'skinBg'; bg.setAttribute('aria-hidden', 'true'); document.body.prepend(bg); }
    let html = '';
    if (id === 'glass') {
      html = `<div class="sk-fallback"></div><iframe class="sk-film" title="Nature film" allow="autoplay; encrypted-media" tabindex="-1"
        src="https://www.youtube-nocookie.com/embed/${FILM}?autoplay=1&mute=1&loop=1&playlist=${FILM}&controls=0&playsinline=1&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&enablejsapi=1"></iframe><div class="sk-tint"></div>`;
    } else if (id === 'aurora') {
      html = '<i class="sk-blob a"></i><i class="sk-blob b"></i><i class="sk-blob c"></i><i class="sk-stars"></i>';
    } else if (id === 'neon') {
      html = '<i class="sk-grid"></i><i class="sk-glow"></i>';
    } else if (id === 'dither') {
      html = '<i class="sk-noise"></i>';
    } else if (id === 'sunset') {
      html = '<i class="sk-sun"></i><i class="sk-hill h1"></i><i class="sk-hill h2"></i><i class="sk-hill h3"></i>';
    }
    // keep the film playing across re-renders: only rebuild when the skin changes
    if (bg.dataset.for !== id) { bg.innerHTML = html; bg.dataset.for = id; }
    bg.hidden = id === 'default';
    if (id === 'glass') {
      // a tap starts the film where autoplay is blocked
      const kick = () => { const f = bg.querySelector('.sk-film'); if (f && f.contentWindow) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*'); };
      document.addEventListener('pointerdown', kick, { once: true });
    }
  }

  function set(id) {
    if (!SKINS.some((s) => s.id === id)) id = 'default';
    cur = id;
    try { localStorage.setItem(KEY, id); } catch (e) {}
    document.documentElement.dataset.skin = id;
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.content = { dither: '#e9e4d6', sunset: '#2a1430', aurora: '#050b17', neon: '#07060d', glass: '#0b1a17' }[id] || '#101312';
    background(id);
    enter();
  }

  // ---- motion: cards rise in, numbers count up (animated skins) ----
  const MOVING = { aurora: 1, neon: 1, glass: 1, sunset: 1, dither: 1 };
  function enter() {
    if (!MOVING[cur] || reduce()) return;
    const view = document.querySelector('.view:not([hidden])');
    if (!view) return;
    view.querySelectorAll(':scope > .card, :scope > .banner, :scope > div > .card').forEach((c, i) => {
      if (c.dataset.sk === '1') return;
      c.dataset.sk = '1';
      c.style.setProperty('--i', Math.min(i, 10));
      c.classList.remove('sk-in'); void c.offsetWidth; c.classList.add('sk-in');
    });
    const big = view.querySelector('.hero .big.num');
    if (big && cur !== 'dither') countUp(big);
  }
  function countUp(el) {
    // the whole-euro part is the first text in the big number (the cents sit in a span after it)
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.textContent));
    if (!node) return;
    const orig = node.textContent, key = el.textContent;
    if (el.dataset.skv === key) return;
    el.dataset.skv = key;
    const n = parseInt(orig.replace(/[^\d]/g, ''), 10);
    if (!isFinite(n) || n < 2) return;
    const sep = (orig.match(/\d([^\d])\d{3}/) || [])[1] || '';
    const fmt = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
    const t0 = performance.now(), dur = 650;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      if (!el.isConnected) return;
      node.textContent = k < 1 ? fmt(Math.round(n * e)) : orig;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---- touch: light follows the finger (glass, neon), cards tilt (neon), ripples ----
  let raf = 0, lastEv = null;
  function onMove(e) {
    lastEv = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const ev = lastEv, x = ev.clientX, y = ev.clientY;
      document.documentElement.style.setProperty('--px', (x / innerWidth).toFixed(3));
      document.documentElement.style.setProperty('--py', (y / innerHeight).toFixed(3));
      if (cur !== 'glass' && cur !== 'neon') return;
      const card = ev.target && ev.target.closest ? ev.target.closest('.card') : null;
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', ((x - r.left) / r.width * 100).toFixed(1) + '%');
      card.style.setProperty('--my', ((y - r.top) / r.height * 100).toFixed(1) + '%');
      if (cur === 'neon' && !reduce()) {
        const rx = ((y - r.top) / r.height - 0.5) * -6, ry = ((x - r.left) / r.width - 0.5) * 8;
        card.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
        card.classList.add('sk-tilt');
      }
    });
  }
  function onLeave(e) {
    const card = e.target && e.target.closest ? e.target.closest('.card') : null;
    if (card && card.classList.contains('sk-tilt')) { card.style.transform = ''; card.classList.remove('sk-tilt'); }
  }
  function ripple(e) {
    if (cur === 'default' || reduce()) return;
    const host = e.target && e.target.closest ? e.target.closest('.btn, .tabbar button, .fab, .card, .icon-btn') : null;
    if (!host) return;
    const r = host.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2;
    const s = document.createElement('span');
    s.className = 'sk-ripple';
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.classList.add('sk-rhost');
    host.appendChild(s);
    setTimeout(() => s.remove(), 700);
  }
  // phone tilt moves the glass light and the sunset layers a little
  function onTilt(e) {
    if (e.gamma == null) return;
    document.documentElement.style.setProperty('--tx', Math.max(-1, Math.min(1, e.gamma / 30)).toFixed(3));
    document.documentElement.style.setProperty('--ty', Math.max(-1, Math.min(1, (e.beta - 40) / 30)).toFixed(3));
  }
  function onScroll() { document.documentElement.style.setProperty('--sy', String(Math.round(scrollY))); }

  function init() {
    set(get());
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerdown', (e) => { onMove(e); ripple(e); }, { passive: true });
    addEventListener('pointerup', onLeave, { passive: true });
    addEventListener('pointerout', onLeave, { passive: true });
    addEventListener('deviceorientation', onTilt, { passive: true });
    addEventListener('scroll', onScroll, { passive: true });
    // new screens: let their cards come in
    obs = new MutationObserver(() => enter());
    const main = document.getElementById('main');
    if (main) obs.observe(main, { childList: true, subtree: true });
  }

  window.Skins = { list: SKINS, get: () => cur, set };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  // apply the look before the first paint
  try { document.documentElement.dataset.skin = get(); } catch (e) {}
})();
