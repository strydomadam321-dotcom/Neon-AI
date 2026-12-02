"use strict";
// Cinematic intro for the sign-in page (signed-out visitors, once per page load).
//
//   dark screen -> stars -> the horizon line draws -> ground, mountains and palms build up -> dawn
//   -> the sun rises from behind the horizon (lens flare, bloom, rays) -> the NEON AI logo lights up letter by letter over the sun
//   -> the logo shrinks and flies into its place in the sign-in card -> the card and its contents fade in.
//
// It animates the REAL scene elements (the same sun, mountains, palms and grid you see afterwards), plus a few helper layers that are
// removed at the end. Only opacity / transform-type properties are animated (cheap, also without a GPU). Everything is made with the
// Web Animations API using fill:"backwards", so there is no flash: index.html's head script puts class "intro" on <html> (scene and card
// hidden), and play() removes it in the same tick the animations start (an animation with a backwards fill holds its first keyframe).
// The background canvases keep their constant 30 fps; nothing here touches them except fading #fx2 / #fx3 in.
//
// Skip: click / tap / any key speeds the rest up (6x) instead of cutting, so it still ends smoothly.
(function () {
  const root = document.documentElement;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const E = { out: "cubic-bezier(.2,.8,.2,1)", io: "cubic-bezier(.65,0,.35,1)", soft: "cubic-bezier(.4,0,.2,1)", rise: "cubic-bezier(.32,.06,.22,1)" };
  const SCENE = [".rs-sky", ".rs-sun", ".rs-clouds", ".rs-mtn", ".rs-palm", ".rs-horizon", ".rs-ground", "#fx2", "#fx3"];
  let started = false;

  // Signed-in visit (or anything else that means "no intro"): bring the scene in with a short fade instead of an abrupt pop.
  function cancel() {
    if (!root.classList.contains("intro")) return;
    for (const el of $$(SCENE.join(", ") + ", .auth-card")) { try { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: "ease-out", fill: "backwards" }); } catch (e) {} }
    root.classList.remove("intro");
  }

  // Sun rays as thin triangles filled with a radial gradient (so they fade out with distance without needing a mask).
  function raysSvg() {
    const NS = "http://www.w3.org/2000/svg", R = 500, n = 30;
    let p = "";
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (Math.random() - .5) * .12, w = (.012 + Math.random() * .028) * (i % 3 === 0 ? 1.7 : 1), len = R * (.55 + Math.random() * .45), o = (.35 + Math.random() * .55).toFixed(2);
      p += `<path d="M0 0L${(Math.cos(a - w) * len).toFixed(1)} ${(Math.sin(a - w) * len).toFixed(1)}L${(Math.cos(a + w) * len).toFixed(1)} ${(Math.sin(a + w) * len).toFixed(1)}Z" fill-opacity="${o}"/>`;
    }
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "-500 -500 1000 1000");
    s.innerHTML = `<defs><radialGradient id="introRg" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="500"><stop offset="0" stop-color="#fff4d6" stop-opacity=".95"/><stop offset=".22" stop-color="#ffc0e4" stop-opacity=".62"/><stop offset=".6" stop-color="#ff7ad8" stop-opacity=".22"/><stop offset="1" stop-color="#ff7ad8" stop-opacity="0"/></radialGradient></defs><g fill="url(#introRg)">${p}</g>`;
    return s;
  }

  async function play() {
    if (started || !root.classList.contains("intro")) return;
    started = true;
    const authEl = $("#auth"), card = $("#authCard"), logo = card && $(".auth-logo .neon-logo", card), sun = $(".rs-sun");
    if (!authEl || authEl.classList.contains("hidden") || !card || !logo || !sun || !card.animate || !$(".rs-front")) { cancel(); return; }
    // Orbitron is only requested once the sign-in card is on screen: wait for it, or the logo would be measured in a fallback font.
    try { await Promise.race([Promise.all([document.fonts.load('800 40px Orbitron'), document.fonts.load('600 16px Orbitron')]), sleep(1500)]); } catch (e) {}
    if (!root.classList.contains("intro")) return;
    try { run(card, logo, sun); }
    catch (e) { try { console.warn("intro failed", e); } catch (e2) {} abort(); }
  }

  let cleanupNow = null;
  function abort() { if (cleanupNow) cleanupNow(); cancel(); }

  function run(card, logo, sun) {
    if (window.neonBusy) window.neonBusy(9000);            // the frame-time governor in fx.js ignores the next few seconds
    const vw = innerWidth, vh = innerHeight, anims = [], nodes = [];
    // the card's own CSS entrance (rise) must be over before the logo is measured
    for (const a of card.getAnimations()) { try { a.finish(); } catch (e) {} }
    const T = logo.getBoundingClientRect(), S = sun.getBoundingClientRect();
    if (T.width < 20 || S.width < 20) throw new Error("sign-in card or sun not laid out");
    const fs = parseFloat(getComputedStyle(logo).fontSize) || 40;

    let skipped = false, ended = false, onKey = null, onResize = null;
    const cleanup = () => {                                                              // defined first, so a failure half-way through setup still removes everything
      if (ended) return; ended = true; cleanupNow = null;
      removeEventListener("keydown", onKey, true); removeEventListener("resize", onResize);
      anims.forEach((a) => { try { a.cancel(); } catch (e) {} });
      nodes.forEach((n) => n.remove());
      logo.style.visibility = "";
    };
    cleanupNow = cleanup;
    const add = (el) => { document.body.appendChild(el); nodes.push(el); return el; };
    const A = (el, kf, o, pseudo) => { if (!el) return null; try { const a = el.animate(kf, pseudo ? Object.assign({}, o, { pseudoElement: pseudo }) : o); anims.push(a); return a; } catch (e) { return null; } };
    const IN = (delay, duration, easing) => ({ delay, duration, easing: easing || E.soft, fill: "backwards" });
    const show = (el, delay, dur, easing, from, to) => A(el, [Object.assign({ opacity: 0 }, from), Object.assign({ opacity: 1 }, to)], IN(delay, dur, easing));

    // ---------- helper layers ----------
    const bars = ["t", "b"].map((k) => { const b = document.createElement("div"); b.className = "intro-bar " + k; if (k === "b") b.innerHTML = "<span>Click or press any key to skip</span>"; return add(b); });
    const shield = add(Object.assign(document.createElement("div"), { className: "intro-shield" }));
    const rays = document.createElement("div"); rays.className = "intro-rays"; rays.appendChild(raysSvg()); sun.insertBefore(rays, sun.firstChild); nodes.push(rays);
    const bloom = document.createElement("div"); bloom.className = "intro-bloom"; sun.appendChild(bloom); nodes.push(bloom);
    const flare = document.createElement("div"); flare.className = "intro-flare"; $(".rs-front").appendChild(flare); nodes.push(flare);

    // The logo that lights up: the same letters as the real one, built big, positioned over the sun's centre.
    const K0 = T.width;
    const K = Math.min(.9 * vw / K0, Math.max(1.5, Math.min(vw * .62, 780) / K0));       // how much bigger than the real one
    const clone = document.createElement("span");
    clone.className = "neon-logo intro-logo"; clone.setAttribute("aria-hidden", "true");
    clone.style.setProperty("--k", K.toFixed(3)); clone.style.fontSize = (fs * K).toFixed(2) + "px";
    const word = [...(logo.dataset.text || "NEON AI")];
    clone.innerHTML = '<i class="ip"></i>' + word.map((ch, i) => ch === " " ? '<span class="sp"></span>' : `<span class="il${i >= 5 ? " m" : ""}">${ch}</span>`).join("");
    add(clone);
    const C = clone.getBoundingClientRect(), cw = C.width, ch = C.height;
    const cy = Math.min(Math.max(S.top + S.height * .5, ch / 2 + vh * .12), vh - ch / 2 - vh * .12), x0 = (vw - cw) / 2, y0 = cy - ch / 2;
    clone.style.left = x0 + "px"; clone.style.top = y0 + "px";                          // placed with left/top, so the scale / flight below pivot on its own top-left corner
    const sFinal = T.width / cw;
    const tag = add(Object.assign(document.createElement("div"), { className: "intro-tag", textContent: "Your private AI workspace" }));
    tag.style.top = (y0 + ch + Math.max(10, ch * .2)) + "px";
    logo.style.visibility = "hidden";                                                   // the real logo stays hidden until the flying one lands on it

    // ---------- timeline (ms) ----------
    // 1) the world builds itself in the dark
    show($("#fx2"), 200, 1800);                                                          // stars
    show($(".rs-horizon"), 350, 1500, E.out, { scale: ".06 1" }, { scale: "1 1" });      // a line of light draws across the horizon
    show($(".rs-ground"), 500, 1100);
    show($("#fx3"), 900, 1400);
    $$(".rs-mtn").forEach((el, i) => { const h = el.getBoundingClientRect().height; show(el, 800 + i * 220, 1500, E.out, { translate: "0 " + (h * .5) + "px" }, { translate: "0 0" }); });
    $$(".rs-palm").forEach((el, i) => { const h = el.getBoundingClientRect().height; show(el, 1300 + i * 120, 1500, E.out, { translate: "0 " + (h * .3) + "px", scale: ".93 .88" }, { translate: "0 0", scale: "1 1" }); });
    A(bars[0], [{ translate: "0 -101%" }, { translate: "0 0" }], IN(0, 900, E.io));
    A(bars[1], [{ translate: "0 101%" }, { translate: "0 0" }], IN(0, 900, E.io));
    // 2) dawn, and the sun comes up from behind the horizon (the ground, mountains and palms cover it as it climbs)
    show($(".rs-sky"), 1500, 3400, E.soft);
    A(sun, [{ opacity: 0 }, { opacity: 1 }], IN(1700, 350, "linear"));
    A(sun, [{ translate: "0 " + (S.height * 1.02) + "px" }, { translate: "0 0" }], IN(1700, 3300, E.rise));
    A(sun, [{ opacity: 0, offset: 0 }], IN(2300, 2300, E.soft), "::after");              // the sun's own glow (ends on whatever the page normally shows)
    A(flare, [
      { opacity: 0, scale: ".04 1", offset: 0, easing: "ease-out" }, { opacity: 1, scale: ".55 1", offset: .28, easing: "ease-in-out" },
      { opacity: .85, scale: ".9 1", offset: .55, easing: "ease-in" }, { opacity: 0, scale: "1.08 1", offset: 1 }], { delay: 2150, duration: 1500, easing: "linear", fill: "backwards" });
    A(bloom, [
      { opacity: 0, transform: "scale(.5)", offset: 0, easing: "ease-out" }, { opacity: .85, transform: "scale(.95)", offset: .26, easing: "ease-in-out" },
      { opacity: .3, transform: "scale(1.1)", offset: .7, easing: "ease-in-out" }, { opacity: 0, transform: "scale(1.2)", offset: 1 }], { delay: 2100, duration: 3400, easing: "linear", fill: "backwards" });
    A(rays, [
      { opacity: 0, transform: "rotate(-18deg) scale(.5)", offset: 0, easing: "ease-out" }, { opacity: .9, transform: "rotate(-9deg) scale(.82)", offset: .22, easing: "ease-in-out" },
      { opacity: .6, transform: "rotate(2deg) scale(1)", offset: .68, easing: "ease-in-out" }, { opacity: 0, transform: "rotate(10deg) scale(1.15)", offset: 1 }], { delay: 2300, duration: 3600, easing: "linear", fill: "backwards" });
    show($(".rs-clouds"), 3200, 1800, E.soft);
    // 3) the logo lights up, tube by tube, over the sun
    A(clone, [{ scale: .9, translate: (cw * .05) + "px " + (ch * .05) + "px" }, { scale: 1, translate: "0 0" }], IN(3300, 1700, E.out));
    A($(".ip", clone), [{ opacity: 0 }, { opacity: 1 }], IN(3300, 1200, E.soft));
    $$(".il", clone).forEach((l, i) => {
      A(l, [{ opacity: 0, offset: 0 }, { opacity: .95, offset: .1 }, { opacity: .1, offset: .17 }, { opacity: 1, offset: .3 }, { opacity: .35, offset: .38 },
        { opacity: 1, offset: .5 }, { opacity: .75, offset: .62 }, { opacity: 1, offset: 1 }], { delay: 3300 + i * 120 + (i >= 5 ? 160 : 0) + Math.random() * 50, duration: 900, easing: "linear", fill: "backwards" });
    });
    A(tag, [{ opacity: 0, translate: "0 10px" }, { opacity: 1, translate: "0 0" }], IN(4200, 900, E.out));
    // 4) the logo shrinks into its place in the card; the bars leave, the card and its contents arrive
    A($(".ip", clone), [{ opacity: 1 }, { opacity: 0 }], { delay: 5200, duration: 700, easing: "ease-out", fill: "forwards" });
    A(tag, [{ opacity: 1 }, { opacity: 0 }], { delay: 5100, duration: 500, easing: "ease-out", fill: "forwards" });
    A(bars[0], [{ translate: "0 0" }, { translate: "0 -101%" }], { delay: 5200, duration: 1000, easing: E.io, fill: "forwards" });
    A(bars[1], [{ translate: "0 0" }, { translate: "0 101%" }], { delay: 5200, duration: 1000, easing: E.io, fill: "forwards" });
    const flight = A(clone, [{ transform: "translate(0px, 0px) scale(1)" }, { transform: `translate(${T.left - x0}px, ${T.top - y0}px) scale(${sFinal})` }], { delay: 5200, duration: 1100, easing: E.io, fill: "forwards" });
    A(card, [{ opacity: 0, transform: "translateY(26px) scale(.965)" }, { opacity: 1, transform: "none" }], IN(5400, 900, E.out));
    // inside the card: opacity only on the form (its checkboxes are positioned against the card, a transform there would move them)
    A($(".auth-sub", card), [{ opacity: 0, translate: "0 14px" }, { opacity: 1, translate: "0 0" }], IN(5650, 700, E.out));
    A($("#tabsC", card), [{ opacity: 0 }, { opacity: 1 }], IN(5740, 700, E.out));
    A($("#authForm", card), [{ opacity: 0 }, { opacity: 1 }], IN(5830, 700, E.out));
    A($(".legal-links", card), [{ opacity: 0, translate: "0 10px" }, { opacity: 1, translate: "0 0" }], IN(5920, 700, E.out));

    root.classList.remove("intro");                                                     // from this tick the animations' first keyframes hold everything hidden

    // ---------- skip, landing and clean-up ----------
    const skip = () => { if (skipped || ended) return; skipped = true; shield.remove(); anims.forEach((a) => { try { a.playbackRate = 6; } catch (e) {} }); };
    onKey = (e) => { if (e.ctrlKey || e.metaKey || e.altKey || ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return; if (e.key !== "Tab") e.preventDefault(); skip(); };
    onResize = () => { if (innerWidth !== vw) skip(); };
    shield.addEventListener("pointerdown", skip);
    addEventListener("keydown", onKey, true);
    addEventListener("resize", onResize);

    // the flying logo has landed on the real one: swap them with a short cross-fade (they are pixel-aligned, this just hides rounding)
    const swap = () => {
      logo.style.visibility = "";
      try { logo.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: "ease-out" }); } catch (e) {}
      try { clone.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: "ease-out", fill: "forwards" }); } catch (e) {}
    };
    if (flight) flight.finished.then(swap, () => {});
    Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => sleep(380)).then(cleanup);
    setTimeout(cleanup, 10000);                                                         // safety net
  }

  window.NeonIntro = { play, cancel };
})();
