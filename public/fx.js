"use strict";
// Visual effects: flickering neon letters, particle network background, cursor spotlight.
(function () {
  const root = document.documentElement;
  // Graphics mode is chosen per device in Settings. CPU (default) keeps everything light; GPU allows glow/blur and full resolution.
  const cpu = () => root.dataset.gfx !== "gpu";

  // ----- flickering neon lettering: every letter gets its own random flicker rhythm -----
  window.neonSplit = function neonSplit(root = document) {
    root.querySelectorAll(".flick").forEach((el) => {
      if (el.dataset.split) return;
      el.dataset.split = "1";
      const text = el.dataset.text || el.textContent;
      el.textContent = "";
      el.setAttribute("aria-label", text);
      const letters = [...text];
      // one or two letters behave like a failing tube
      const dying = new Set([1 + Math.floor(Math.random() * 3)]);
      letters.forEach((ch, i) => {
        const s = document.createElement("span");
        s.setAttribute("aria-hidden", "true");
        if (ch === " ") { s.className = "sp"; el.appendChild(s); return; }
        s.className = "l" + (dying.has(i) ? " dying" : "");
        s.textContent = ch;
        s.style.setProperty("--d", (4 + Math.random() * 7).toFixed(2) + "s");
        s.style.setProperty("--delay", (-Math.random() * 8).toFixed(2) + "s");
        el.appendChild(s);
      });
    });
  };
  neonSplit();

  // ----- spotlight that follows the cursor on glass panels -----
  document.addEventListener("pointermove", (e) => {
    const t = e.target.closest && e.target.closest(".spot");
    if (!t) return;
    const r = t.getBoundingClientRect();
    t.style.setProperty("--sx", e.clientX - r.left + "px");
    t.style.setProperty("--sy", e.clientY - r.top + "px");
  }, { passive: true });

  // ----- particle network -----
  const cv = document.getElementById("fx");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  // Retro scene: two small canvases ABOVE the scene instead of a full-screen one below it and another above. #fx2 covers the sky (stars, shooting stars),
  // #fx3 covers the ground (rolling grid, sparkles). Each is only as big as what it draws, so there is far less to composite on every frame.
  const cv2 = document.getElementById("fx2"), c2 = cv2 && cv2.getContext("2d");
  const cv3 = document.getElementById("fx3"), c3 = cv3 && cv3.getContext("2d");
  let w = 0, h = 0, dpr = 1, pts = [], stars = [], raf = 0, hz = 0, lastSky = 0;
  let meteors = [], queue = [], nextMeteor = 0, embers = [], lastT = 0, wasRetro = false;
  const mouse = { x: -9999, y: -9999 };
  const COLORS = ["0,229,255", "255,43,214", "139,92,246"];

  function resize() {
    dpr = cpu() ? 1 : Math.min(devicePixelRatio || 1, 2);          // CPU mode: never more pixels than the screen has
    const lite = cpu() ? 0.55 : 1, retro = root.dataset.theme === "retro";
    w = innerWidth; h = innerHeight; hz = Math.round(hzY());
    if (retro) { cv.width = cv.height = 1; }                       // the particle network isn't used in the retro scene: don't keep a full-screen canvas around
    else { cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
    if (cv2) { cv2.style.top = "0px"; cv2.style.height = hz + "px"; cv2.width = w * dpr; cv2.height = hz * dpr; c2.setTransform(dpr, 0, 0, dpr, 0, 0); }
    if (cv3) { cv3.style.top = hz + "px"; cv3.style.height = (h - hz) + "px"; cv3.width = w * dpr; cv3.height = Math.max(1, h - hz) * dpr; c3.setTransform(dpr, 0, 0, dpr, 0, 0); }
    const n = Math.round(Math.min(90, (w * h) / 22000) * lite);
    const ns = Math.round(Math.min(220, (w * h) / 7000) * lite * 0.82);
    // stars live in the clear sky above the mountain tops and outside the sun's disc (they're drawn above the scene now, so nothing may need to hide them)
    const skyTop = Math.max(40, hz - h * 0.19 - 6), sunEl = document.querySelector(".rs-sun"), sr = sunEl ? sunEl.getBoundingClientRect() : null;
    const sun = sr && sr.width > 10 ? { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2, r: sr.width / 2 + 4 } : null;
    stars = [];
    for (let tries = 0; stars.length < ns && tries < ns * 4; tries++) {
      const x = Math.random() * w, y = Math.random() * skyTop;
      if (sun && (x - sun.x) ** 2 + (y - sun.y) ** 2 < sun.r * sun.r) continue;
      stars.push({ x, y, r: Math.random() * 1.3 + 0.3, ph: Math.random() * 6.28, sp: 0.6 + Math.random() * 1.6, c: Math.random() < 0.18 ? "255,150,230" : Math.random() < 0.12 ? "140,240,255" : "255,255,255" });
    }
    pts = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - .5) * .35, vy: (Math.random() - .5) * .35,
      r: Math.random() * 1.6 + .6, c: COLORS[Math.floor(Math.random() * COLORS.length)], ph: Math.random() * 6.28,
    }));
    lastSky = 0;
  }

  const rnd = (a, b) => a + Math.random() * (b - a);

  // soft dot: GPU mode uses a real glow, CPU mode (where shadowBlur is very slow) uses a bigger faint circle underneath
  function dot(g, x, y, r, rgb, a, glow) {
    if (cpu()) {
      g.fillStyle = `rgba(${rgb},${a * 0.18})`; g.beginPath(); g.arc(x, y, r * 3, 0, 6.283); g.fill();
      g.fillStyle = `rgba(${rgb},${a})`; g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill();
    } else {
      g.fillStyle = `rgba(${rgb},${a})`; g.shadowColor = `rgba(${rgb},1)`; g.shadowBlur = glow;
      g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill(); g.shadowBlur = 0;
    }
  }

  // perspective grid that rolls toward you, drawn with plain 2D lines (cheap on any computer; used in CPU mode)
  function drawGrid(g, hz, rgb, alpha, t) {
    const depth = h - hz, vx = w / 2;
    if (depth < 40) return;
    const fade = g.createLinearGradient(0, hz, 0, h);
    fade.addColorStop(0, `rgba(${rgb},0)`); fade.addColorStop(0.25, `rgba(${rgb},${alpha * 0.55})`); fade.addColorStop(1, `rgba(${rgb},${alpha})`);
    const S = Math.max(70, w / 8);                                    // spacing of the lines at the bottom edge
    g.lineWidth = 1.3; g.strokeStyle = fade; g.beginPath();
    for (let i = -14; i <= 14; i++) { g.moveTo(vx + i * S * 0.05, hz); g.lineTo(vx + i * S, h); }
    g.stroke();
    const K = 15, phase = (t / 1700) % 1;
    for (let k = 0; k < K; k++) {
      const z = (k + phase) / K, y = hz + depth * Math.pow(z, 2.3), a = alpha * (0.2 + 0.8 * z);
      g.strokeStyle = `rgba(${rgb},${a * 0.22})`; g.lineWidth = 4.5; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();   // glow
      g.strokeStyle = `rgba(${rgb},${a})`; g.lineWidth = 1.4; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();           // line
    }
  }
  const hzY = () => h * (w <= 820 ? 0.66 : 0.70);

  let meteorId = 0;
  // Shooting stars start just off a screen edge and fly through the clear sky (above the mountains)
  // until they have completely left the screen. They never fade out or end early.
  function spawnMeteor(delay = 0) {
    const skyMax = hzY() - h * 0.19 - 12;                       // lowest point they may reach: above the mountain tops
    const ltr = Math.random() < 0.5, len = rnd(110, 280), fromTop = Math.random() < 0.3, sp = rnd(520, 1050);
    const x0 = fromTop ? rnd(w * 0.05, w * 0.95) : ltr ? -len * 0.1 : w + len * 0.1;
    const y0 = fromTop ? -16 : rnd(-10, Math.max(40, skyMax * 0.5));
    const dx = ltr ? w + len * 1.2 - x0 : x0 + len * 1.2;       // distance to travel to be fully off-screen sideways
    const angMax = Math.atan(Math.max(10, skyMax - y0) / Math.max(200, dx));
    const ang = rnd(Math.min(0.1, angMax), Math.min(0.55, angMax));
    queue.push({ at: lastT + delay, m: {
      id: ++meteorId, x: x0, y: y0, vx: (ltr ? 1 : -1) * Math.cos(ang) * sp, vy: Math.sin(ang) * sp, len, wd: rnd(1.3, 2.6),
      c: Math.random() < 0.6 ? "255,140,225" : "120,240,255", life: 1,
    } });
  }

  // sky canvas: twinkling stars and shooting stars
  let skyDraws = 0, groundDraws = 0;
  function drawSky(t, dt) {
    skyDraws++; c2.clearRect(0, 0, w, hz);
    const starDim = document.body.classList.contains("in-app") ? 0.72 : 1;         // inside the app the scene is dimmed so text stays readable
    for (const st of stars) {
      const a = (0.3 + 0.7 * Math.abs(Math.sin(t / 1000 * st.sp + st.ph))) * starDim;
      c2.fillStyle = `rgba(${st.c},${a})`;
      c2.beginPath(); c2.arc(st.x, st.y, st.r, 0, 6.283); c2.fill();
      if (st.r > 1.05) {                       // little cross-shaped glints on the bigger stars
        const L = st.r * 6 * a;
        c2.strokeStyle = `rgba(${st.c},${a * 0.6})`; c2.lineWidth = 0.7;
        c2.beginPath(); c2.moveTo(st.x - L, st.y); c2.lineTo(st.x + L, st.y); c2.moveTo(st.x, st.y - L); c2.lineTo(st.x, st.y + L); c2.stroke();
      }
    }
    c2.globalCompositeOperation = "lighter";
    for (let i = meteors.length - 1; i >= 0; i--) {
      const m = meteors[i], sp = Math.hypot(m.vx, m.vy), ux = m.vx / sp, uy = m.vy / sp;
      const tx = m.x - ux * m.len, ty = m.y - uy * m.len;
      const g = c2.createLinearGradient(m.x, m.y, tx, ty);
      g.addColorStop(0, `rgba(255,255,255,${m.life})`); g.addColorStop(0.25, `rgba(${m.c},${m.life * 0.7})`); g.addColorStop(1, `rgba(${m.c},0)`);
      c2.strokeStyle = g; c2.lineWidth = m.wd; c2.lineCap = "round";
      c2.beginPath(); c2.moveTo(m.x, m.y); c2.lineTo(tx, ty); c2.stroke();
      dot(c2, m.x, m.y, m.wd * 0.9, "255,255,255", m.life, 14);
      m.x += m.vx * dt; m.y += m.vy * dt;
      const tailX = m.x - ux * m.len, tailY = m.y - uy * m.len;
      if ((m.vx > 0 ? tailX > w + 4 : tailX < -4) || tailY > hz + 4) meteors.splice(i, 1);
    }
    c2.shadowBlur = 0; c2.globalCompositeOperation = "source-over";
  }
  // shooting stars: about one every 1-2.5 s, with the occasional shower of several in a row (the timer runs even when the sky isn't being redrawn)
  function meteorTimer(t) {
    if (t > nextMeteor) {
      if (Math.random() < 0.16) { const n = 3 + Math.floor(Math.random() * 4); for (let i = 0; i < n; i++) spawnMeteor(i * rnd(120, 340)); nextMeteor = t + rnd(3500, 6000); }
      else { spawnMeteor(0); nextMeteor = t + rnd(900, 2400); }
    }
    for (let i = queue.length - 1; i >= 0; i--) if (t >= queue[i].at) { meteors.push(queue[i].m); queue.splice(i, 1); }
  }
  // ground canvas: the rolling grid (CPU mode; GPU mode has the CSS one) and sparkles rising from it
  function drawGround(t, dt, sparkles) {
    const gh = h - hz; if (gh < 10) return;
    groundDraws++; c3.clearRect(0, 0, w, gh);
    c3.globalCompositeOperation = "lighter";
    if (sparkles && embers.length < (cpu() ? 28 : 70) && Math.random() < dt * 22) embers.push({ x: rnd(0, w), y: rnd(hz + 6, h), vy: -rnd(18, 55), ph: rnd(0, 6.28), r: rnd(0.8, 2.1), life: 0, max: rnd(3.2, 6.5), c: ["255,120,225", "90,240,255", "255,255,255"][Math.floor(Math.random() * 3)] });
    c3.save(); c3.translate(0, -hz);                                // the embers keep their screen coordinates
    for (let i = embers.length - 1; i >= 0; i--) {
      const e = embers[i]; e.life += dt; e.y += e.vy * dt; e.x += Math.sin(e.life * 1.6 + e.ph) * 14 * dt;
      const k = e.life / e.max, near = Math.min(1, (e.y - hz) / 70), a = Math.sin(Math.min(1, k) * Math.PI) * 0.85 * Math.max(0, near);   // they fade out as they reach the horizon
      if (a > 0.01) dot(c3, e.x, e.y, e.r, e.c, a, 10);
      if (k >= 1 || e.y < hz + 2) embers.splice(i, 1);
    }
    c3.restore(); c3.shadowBlur = 0; c3.globalCompositeOperation = "source-over";
    if (cpu()) { c3.save(); c3.translate(0, -hz); drawGrid(c3, hz, "61,240,255", document.body.classList.contains("in-app") ? 0.5 : 0.95, t); c3.restore(); }   // CSS 3D grid is hidden in CPU mode
  }

  // ----- keeping the page smooth -----
  // 1. While you are using the interface (a click, a key press, scrolling) the background rests for a moment, so the interface gets the whole frame budget.
  // 2. If the computer still can't keep up, the background steps down a quality level by itself (remembered for this tab session):
  //    level 1 = fewer frames, no shooting stars or sparkles; level 2 = the background stops moving (one still picture).
  let busyUntil = 0, busyT = 0, tier = 0, ema = 16.7, slow = 0, lastRaf = 0, frozen = false;
  try { tier = Math.min(2, Number(sessionStorage.getItem("neon-fxtier")) || 0); } catch {}
  root.dataset.fxtier = String(tier);
  if (tier >= 1) { window.__fxDowngraded = true; if (root.dataset.gfx === "gpu") root.dataset.gfx = "cpu"; }     // app.js keeps a "GPU mode" tab on the light look once the computer has shown it can't cope (no flash of heavy effects after a reload)
  const setTier = (n) => {
    tier = n; frozen = false; root.dataset.fxtier = String(n); try { sessionStorage.setItem("neon-fxtier", String(n)); } catch {}
    if (n >= 1) { window.__fxDowngraded = true; if (root.dataset.gfx === "gpu") root.dataset.gfx = "cpu"; resize(); }   // not saved: Settings still shows the choice you made
    window.dispatchEvent(new CustomEvent("neon-fx-tier", { detail: n }));
  };
  function busy(ms) {
    const now = performance.now(); busyUntil = Math.max(busyUntil, now + ms);
    if (!root.classList.contains("ui-busy")) root.classList.add("ui-busy");
    clearTimeout(busyT); busyT = setTimeout(() => root.classList.remove("ui-busy"), Math.max(0, busyUntil - performance.now()) + 30);
  }
  window.neonBusy = busy;
  addEventListener("pointerdown", () => busy(900), { passive: true, capture: true });
  addEventListener("keydown", (e) => { if (!e.repeat) busy(350); }, { passive: true, capture: true });
  addEventListener("wheel", () => busy(250), { passive: true, capture: true });

  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (lastRaf && !document.hidden) {                          // how long do frames really take on this computer?
      const d = t - lastRaf;
      if (d < 500 && t > busyUntil + 400) { ema += (d - ema) * 0.08; slow = ema > 50 ? slow + d : Math.max(0, slow - d * 2); if (slow > 3500 && tier < 2) { setTier(tier + 1); slow = 0; ema = 16.7; } }
    }
    lastRaf = t;
    if (root.classList.contains("no-bg-anim") || t < busyUntil) return;
    const gap = tier >= 1 ? 66 : cpu() ? 30 : 0;                // CPU mode: about 30 frames a second; level 1: about 15
    if (lastT && t - lastT < gap) return;
    const dt = Math.min(0.05, (t - (lastT || t)) / 1000); lastT = t;
    if (root.dataset.theme === "retro") {
      wasRetro = true;
      if (tier >= 2) { if (!frozen) { drawSky(t, 0); drawGround(t, 0, false); frozen = true; } return; }
      if (tier === 0) meteorTimer(t);
      if (meteors.length || t - lastSky > (tier === 0 ? (cpu() ? 140 : 70) : 250)) { drawSky(t, dt); lastSky = t; }   // the stars only need a few updates a second; shooting stars need every frame
      drawGround(t, dt, tier === 0);
      return;
    }
    if (wasRetro) { wasRetro = false; if (c2) c2.clearRect(0, 0, w, hz); if (c3) c3.clearRect(0, 0, w, h); }
    if (tier >= 2 && frozen) return;
    ctx.clearRect(0, 0, w, h);
    if (cpu()) drawGrid(ctx, h * 0.5, "0,229,255", 0.26, t);                                    // replaces the CSS 3D grid
    const LINK = 130, k = dt * 60;                                                              // k keeps the speed the same at any frame rate
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      p.x += p.vx * k; p.y += p.vy * k;
      if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
      if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
      // gentle push away from the cursor
      const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
      if (d2 < 14000) { const f = (1 - d2 / 14000) * .6; p.x += dx * f * .05; p.y += dy * f * .05; }
      const tw = .55 + .45 * Math.sin(t / 700 + p.ph);
      dot(ctx, p.x, p.y, p.r, p.c, .35 + tw * .55, 10);
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j], ax = p.x - q.x, ay = p.y - q.y, dd = ax * ax + ay * ay;
        if (dd < LINK * LINK) {
          const a = (1 - Math.sqrt(dd) / LINK) * .22;
          ctx.strokeStyle = `rgba(${p.c},${a})`; ctx.lineWidth = .7;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
      }
    }
    // cursor halo
    if (mouse.x > 0 && tier === 0) {
      const g = ctx.createRadialGradient(mouse.x, mouse.y, 0, mouse.x, mouse.y, 160);
      g.addColorStop(0, "rgba(0,229,255,.10)"); g.addColorStop(1, "rgba(0,229,255,0)");
      ctx.fillStyle = g; ctx.fillRect(mouse.x - 160, mouse.y - 160, 320, 320);
    }
    if (tier >= 2) frozen = true;
  }

  window.__neonFx = { meteors: () => meteors.map((m) => ({ id: m.id, x: m.x, y: m.y, vx: m.vx, vy: m.vy, len: m.len })), skyMax: () => hzY() - h * 0.19 - 12, size: () => [w, h], stats: () => ({ tier, skyDraws, groundDraws, hz, stars: stars.length, busy: performance.now() < busyUntil }), stars: () => stars.map((s) => [s.x, s.y]), sun: () => { const e = document.querySelector(".rs-sun"), r = e && e.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 } : null; } };
  addEventListener("resize", resize);
  addEventListener("neon-look", () => { frozen = false; resize(); });   // fired when Settings changes the look or graphics mode
  addEventListener("pointermove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
  addEventListener("pointerleave", () => { mouse.x = mouse.y = -9999; });
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(raf); lastRaf = 0; slow = 0;
    if (!document.hidden) raf = requestAnimationFrame(frame);
  });
  resize();
  raf = requestAnimationFrame(frame);
})();
