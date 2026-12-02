// Support tickets. Anyone can send one (the pop-up opened from "Contact support"); dev accounts read them in the Support tickets inbox
// (Settings > Developer). The look follows the donuteco.xyz ticket pop-up: pick what you need, the form slides in, then a "sent" screen.
(function () {
  "use strict";
  const SPRING = "cubic-bezier(.3, 1.25, .4, 1)";
  let H = null;                                                    // helpers from app.js: { api, toast, dialog, icon, onCount }
  const CATS = [
    { id: "account", e: "🔑", t: "Sign-up & account", d: "Can't get in, want an account, login trouble" },
    { id: "usage", e: "⚡", t: "More usage", d: "Ask for the full usage allowance" },
    { id: "billing", e: "💳", t: "Billing & plans", d: "Plans, payments, refunds" },
    { id: "bug", e: "🐞", t: "Report a bug", d: "Something is broken or looks wrong" },
    { id: "other", e: "💬", t: "Something else", d: "Questions, ideas, anything at all" },
  ];
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ago = (t) => { const s = Math.max(1, Math.round((Date.now() - t) / 1000)); return s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 86400 ? Math.floor(s / 3600) + " h ago" : s < 604800 ? Math.floor(s / 86400) + " d ago" : new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }); };

  // ---------- the pop-up anyone can use ----------
  let box = null, cat = CATS[CATS.length - 1];
  function build() {
    if (box) return box;
    box = document.createElement("div"); box.id = "support"; box.className = "overlay hidden";
    box.innerHTML = `<div class="card sup-card" role="dialog" aria-modal="true" aria-labelledby="supTitle">
      <div class="sup-head"><span class="sup-badge">Support</span><button type="button" class="icon" id="supX" aria-label="Close">${H.icon("x")}</button></div>
      <div class="sup-steps" id="supSteps">
        <div class="sup-step" data-s="choose">
          <h3 id="supTitle">What do you need?</h3><p class="sup-sub">Pick one and your message goes to the right place.</p>
          <div class="sup-opts">${CATS.map((c, i) => `<button type="button" class="sup-opt" data-c="${c.id}" style="--i:${i}"><span class="e">${c.e}</span><b>${c.t}</b><small>${c.d}</small></button>`).join("")}</div>
        </div>
        <div class="sup-step" data-s="form" hidden>
          <button type="button" class="sup-back" id="supBack">${H.icon("back")}Back</button>
          <h3 id="supFormTitle">Tell us what's up</h3><p class="sup-sub" id="supFormSub">We'll reply by email. The more detail the better.</p>
          <form id="supForm" novalidate>
            <div class="sup-row2">
              <label class="sup-f" data-f="name"><span>Name <em>(optional)</em></span><input id="supName" maxlength="60" autocomplete="name" placeholder="Your name"></label>
              <label class="sup-f" data-f="email"><span>Email</span><input id="supEmail" type="email" maxlength="120" autocomplete="email" placeholder="you@example.com" inputmode="email"></label>
            </div>
            <label class="sup-f" data-f="subject"><span>Subject</span><input id="supSubject" maxlength="120" placeholder="A few words about it"></label>
            <label class="sup-f" data-f="message"><span>Message <em id="supCount">0 / 4000</em></span><textarea id="supMsg" rows="6" maxlength="4000" placeholder="What's up? The more detail the better."></textarea></label>
            <label class="sup-trap" aria-hidden="true">Leave this empty <input name="website" id="supTrap" tabindex="-1" autocomplete="off"></label>
            <p class="sup-err" id="supErr" role="alert"></p>
            <button type="submit" class="btn primary big" id="supSend"><span class="lbl">Send ticket</span><span class="spin"></span></button>
          </form>
        </div>
        <div class="sup-step" data-s="done" hidden>
          <div class="sup-done"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="M15 27 L23 35 L38 18"/></svg>
            <h3>Ticket sent</h3><p class="sup-ref" id="supRef"></p><p class="sup-sub" id="supDoneTxt"></p>
            <button type="button" class="btn primary" id="supClose"><span class="lbl">Close</span></button></div>
        </div>
      </div></div>`;
    document.body.appendChild(box);
    const $ = (s) => box.querySelector(s);
    $("#supX").onclick = $("#supClose").onclick = close;
    box.onmousedown = (e) => { if (e.target === box) close(); };
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
    box.querySelectorAll(".sup-opt").forEach((b) => (b.onclick = () => { cat = CATS.find((c) => c.id === b.dataset.c); applyCat(); go("form"); }));
    $("#supBack").onclick = () => go("choose");
    $("#supMsg").oninput = () => ($("#supCount").textContent = $("#supMsg").value.length + " / 4000");
    box.querySelectorAll(".sup-f input, .sup-f textarea").forEach((i) => i.addEventListener("input", () => i.closest(".sup-f").classList.remove("bad")));
    $("#supForm").onsubmit = send;
    return box;
  }
  // the form's wording follows the category (More usage asks what you use NEON AI for)
  function applyCat() {
    const $ = (s) => box.querySelector(s), u = cat.id === "usage";
    $("#supFormTitle").textContent = cat.e + "  " + cat.t;
    $("#supFormSub").textContent = u ? "Everyone starts with the standard allowance. Tell us what you use NEON AI for and why you need more, and we'll take a look." : "We'll reply by email. The more detail the better.";
    $("#supMsg").placeholder = u ? "What do you use NEON AI for, and why do you need more usage?" : "What's up? The more detail the better.";
  }
  function go(name) {
    const wrap = box.querySelector("#supSteps"), from = wrap.querySelector(".sup-step:not([hidden])"), to = wrap.querySelector(`[data-s="${name}"]`);
    if (!from || from === to) return;
    const h0 = wrap.offsetHeight; wrap.style.height = h0 + "px"; wrap.classList.add("morph"); from.classList.add("out");
    setTimeout(() => {
      from.hidden = true; from.classList.remove("out"); to.hidden = false; to.classList.add("in");
      wrap.style.height = "auto"; const h1 = wrap.offsetHeight; wrap.style.height = h1 + "px";
      const an = wrap.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: 650, easing: SPRING });
      an.onfinish = an.oncancel = () => { wrap.style.height = ""; wrap.classList.remove("morph"); to.classList.remove("in"); };
      const f = name === "form" ? box.querySelector("#supEmail") : null; if (f) f.focus({ preventScroll: true });
    }, 190);
  }
  function fieldErr(name, msg) {
    const f = box.querySelector(`[data-f="${name}"]`); if (f) { f.classList.remove("bad"); void f.offsetWidth; f.classList.add("bad"); f.querySelector("input,textarea").focus(); }
    box.querySelector("#supErr").textContent = msg;
  }
  async function send(e) {
    e.preventDefault();
    const $ = (s) => box.querySelector(s), v = { name: $("#supName").value.trim(), email: $("#supEmail").value.trim(), subject: $("#supSubject").value.trim(), message: $("#supMsg").value.trim() };
    $("#supErr").textContent = "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) return fieldErr("email", "Enter a valid email so we can reply.");
    if (v.subject.length < 3) return fieldErr("subject", "Add a short subject (at least 3 characters).");
    if (v.message.length < 10) return fieldErr("message", "Tell us a bit more (at least 10 characters).");
    const btn = $("#supSend"); btn.classList.add("loading"); btn.disabled = true;
    try {
      const d = await H.api("/api/support", { method: "POST", noAuthRedirect: true, body: { ...v, category: cat.id, website: $("#supTrap").value } });
      $("#supRef").textContent = d.ref; $("#supDoneTxt").textContent = `We'll reply to ${v.email}. Keep the reference above if you need to write to us again.`;
      ["#supSubject", "#supMsg"].forEach((s) => ($(s).value = "")); $("#supCount").textContent = "0 / 4000";
      go("done");
    } catch (err) { if (err.field) fieldErr(err.field, err.message); else $("#supErr").textContent = err.message || "Couldn't send that. Please try again."; }
    finally { btn.classList.remove("loading"); btn.disabled = false; }
  }
  function open(o) {
    build(); const wrap = box.querySelector("#supSteps");
    wrap.querySelectorAll(".sup-step").forEach((s) => { s.hidden = s.dataset.s !== "choose"; s.classList.remove("in", "out"); });
    box.querySelector("#supErr").textContent = ""; box.classList.remove("hidden", "out");
    box.querySelectorAll(".sup-opt").forEach((b) => b.classList.toggle("suggest", !!o && o.suggest === b.dataset.c));
    const direct = o && o.category && CATS.find((c) => c.id === o.category);
    if (direct) {                                                  // e.g. the "More usage" button: open straight on the form
      cat = direct; applyCat();
      const $ = (s) => box.querySelector(s); if (o.email && !$("#supEmail").value) $("#supEmail").value = o.email; if (o.subject && !$("#supSubject").value) $("#supSubject").value = o.subject;
      wrap.querySelectorAll(".sup-step").forEach((s) => { s.hidden = s.dataset.s !== "form"; });
      const f = wrap.querySelector('[data-s="form"]'); f.classList.add("in"); setTimeout(() => f.classList.remove("in"), 900);
      setTimeout(() => $("#supMsg").focus({ preventScroll: true }), 350);
    }
  }
  function close() { if (!box) return; box.classList.add("out"); setTimeout(() => { box.classList.add("hidden"); box.classList.remove("out"); }, 240); }

  // ---------- the inbox for dev accounts ----------
  let inb = null, data = { tickets: [], counts: { open: 0, resolved: 0, unseen: 0 }, mail: true }, tab = "open", sel = 0, timer = 0;
  let follow = 0;                                                  // after approving or declining, the panel follows that ticket to the tab it moved to
  const drafts = new Map(), composing = new Set();             // an unsent reply survives the 30 s refresh and switching tickets
  function buildInbox() {
    if (inb) return inb;
    inb = document.createElement("div"); inb.id = "inbox"; inb.className = "overlay hidden";
    inb.innerHTML = `<div class="card inb-card" role="dialog" aria-modal="true" aria-label="Support tickets">
      <div class="inb-head"><div><h3>Support tickets</h3><p class="sup-sub" id="inbSub"></p></div>
        <div class="inb-acts"><button type="button" class="btn small" id="inbRefresh">${H.icon("refresh")}<span>Refresh</span></button><button type="button" class="icon" id="inbX" aria-label="Close">${H.icon("x")}</button></div></div>
      <div class="inb-tabs" id="inbTabs"><button data-t="open">Open <i></i></button><button data-t="resolved">Resolved <i></i></button><button data-t="all">All <i></i></button></div>
      <div class="inb-body" id="inbBody"><div class="inb-list" id="inbList"></div><div class="inb-detail" id="inbDetail"></div></div></div>`;
    document.body.appendChild(inb);
    const $ = (s) => inb.querySelector(s);
    $("#inbX").onclick = closeInbox; inb.onmousedown = (e) => { if (e.target === inb) closeInbox(); };
    inb.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeInbox(); } });
    $("#inbRefresh").onclick = () => load(true);
    $("#inbTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { tab = b.dataset.t; sel = 0; paint(); }));
    return inb;
  }
  const shown = () => data.tickets.filter((t) => tab === "all" || (tab === "open" ? t.status === "open" : t.status !== "open"));
  function paint(animate) {
    const $ = (s) => inb.querySelector(s), list = shown(), cur = list.find((t) => t.id === sel) || null;
    $("#inbSub").textContent = data.counts.open ? `${data.counts.open} open${data.counts.unseen ? `, ${data.counts.unseen} new` : ""}` : "Nothing open. Nice.";
    $("#inbTabs").querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.t === tab); b.querySelector("i").textContent = b.dataset.t === "open" ? data.counts.open : b.dataset.t === "resolved" ? data.counts.resolved : data.counts.open + data.counts.resolved; });
    $("#inbList").innerHTML = list.length ? list.map((t, i) => `<button type="button" class="inb-row${t.id === sel ? " on" : ""}${t.seen ? "" : " new"}" data-id="${t.id}" style="--i:${animate ? Math.min(i, 8) : 0}"><span class="dot"></span><span class="mid"><b>${esc(t.subject)}</b><small>${esc(t.category)} · ${esc(t.name || t.email)}</small></span><time>${ago(t.at)}</time></button>`).join("") : `<p class="inb-empty">${tab === "resolved" ? "No resolved tickets yet." : "No tickets here. Nothing is on fire."}</p>`;
    $("#inbList").querySelectorAll(".inb-row").forEach((r) => (r.onclick = () => { sel = Number(r.dataset.id); markSeen(sel); paint(); inb.querySelector("#inbBody").classList.add("show-detail"); }));
    $("#inbDetail").innerHTML = cur ? `<button type="button" class="sup-back inb-back" id="inbBack">${H.icon("back")}All tickets</button>
      <div class="inb-dh"><span class="sup-ref">${esc(cur.ref)}</span><span class="chip ${cur.status === "open" ? "open" : "done"}">${cur.status === "open" ? "Open" : "Resolved"}</span><span class="chip">${esc(cur.category)}</span>${cur.account ? '<span class="chip">Signed in</span>' : ""}</div>
      <h4>${esc(cur.subject)}</h4><p class="inb-from">${esc(cur.name || "No name")} &lt;<a href="mailto:${esc(cur.email)}">${esc(cur.email)}</a>&gt; · ${esc(new Date(cur.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}</p>
      <div class="inb-msg">${esc(cur.message)}</div>
      ${data.mail ? "" : `<p class="inb-warn">Email isn't set up on the server yet (RESEND_API_KEY), so replies and approvals can't be sent.</p>`}
      ${(cur.thread || []).length ? `<div class="inb-thread">${cur.thread.map((m) => `<div class="inb-sent ${esc(m.kind)}"><b>${m.kind === "reply" ? "You replied" : m.kind === "approved" ? "Approved" : "Declined"} · ${esc(new Date(m.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}${m.by ? " · " + esc(m.by) : ""}</b><p>${m.kind === "reply" ? "“" + esc(m.body) + "”" : esc(m.body)}</p></div>`).join("")}</div>` : ""}
      ${acctRow(cur)}
      <div class="inb-compose" id="inbCompose"${composing.has(cur.id) ? "" : " hidden"}><textarea id="inbDraft" maxlength="4000" placeholder="Write your reply. NEON AI emails it to ${esc(cur.email)}.">${esc(drafts.get(cur.id) || "")}</textarea>
        <div class="row"><button type="button" class="btn small ai" id="inbAI">${H.icon("bolt")}<span>Write with AI</span></button><span class="acts2"><button type="button" class="btn small" id="inbCancel">Cancel</button><button type="button" class="btn primary small" id="inbSend">${H.icon("mail")}<span>Send reply</span></button></span></div><small class="hint2">Sent from the NEON AI address with the ticket number in the subject. The AI only types a draft into the box: you read it, change it and press Send.</small></div>
      <div class="inb-btns"><button type="button" class="btn primary small" id="inbReply">${H.icon("mail")}<span>Reply</span></button>
        <button type="button" class="btn small" id="inbToggle">${cur.status === "open" ? "Mark resolved" : "Reopen"}</button><button type="button" class="btn small danger" id="inbDel">${H.icon("trash")}<span>Delete</span></button></div>`
      : `<div class="inb-none">Select a ticket to read it</div>`;
    const bk = $("#inbBack"); if (bk) bk.onclick = () => $("#inbBody").classList.remove("show-detail");
    if (cur && !cur.seen) markSeen(cur.id);                          // a ticket you are looking at counts as seen
    if (cur) {
      $("#inbToggle").onclick = () => act(cur, cur.status === "open" ? "resolve" : "reopen"); $("#inbDel").onclick = () => remove(cur);
      const comp = $("#inbCompose"), draft = $("#inbDraft");
      $("#inbReply").onclick = () => { composing.add(cur.id); comp.hidden = false; draft.focus(); };
      $("#inbCancel").onclick = () => { composing.delete(cur.id); comp.hidden = true; };
      draft.oninput = () => drafts.set(cur.id, draft.value);
      $("#inbSend").onclick = () => sendReply(cur, draft.value, $("#inbSend"));
      $("#inbAI").onclick = () => aiDraft(cur, draft, $("#inbAI"));
      const ap = $("#inbApprove"), dc = $("#inbDecline"), us = $("#inbUsage"); if (ap) ap.onclick = () => approve(cur, ap); if (dc) dc.onclick = () => decline(cur, dc); if (us) us.onclick = () => setUsage(cur.usage.id, cur.usage.username, us.dataset.full !== "1", us);
    }
  }
  // the "account" line of a ticket: is the email already registered, and has it been approved or declined?
  function acctRow(t) {
    if (t.category === "More usage" && t.usage) {                   // a request for the full allowance: one button
      const full = t.usage.full;
      return `<div class="inb-acct"><span class="st">${full ? `<b>${esc(t.usage.username)}</b> has <b>full usage</b>.` : `<b>${esc(t.usage.username)}</b> is on the standard usage (a quarter of full).`}</span><button type="button" class="btn ${full ? "" : "good"} small" id="inbUsage" data-id="${t.usage.id}" data-full="${full ? 1 : 0}">${H.icon("bolt")}<span>${full ? "Back to standard" : "Grant full usage"}</span></button></div>`;
    }
    if (data.signupsOpen && !t.registered) return `<div class="inb-acct"><span class="st">Sign-ups are open, so this person can create an account themselves.</span></div>`;
    if (t.registered) return `<div class="inb-acct"><span class="st"><b>This email already has an account.</b> Nothing to approve.</span></div>`;
    const a = t.approval, when = a ? new Date(a.at).toLocaleDateString([], { day: "numeric", month: "short" }) : "";
    const st = !a ? "This email has <b>no account</b> yet and sign-ups are closed." : a.status === "approved" || a.status === "opened" ? `<b>Approved</b> on ${esc(when)}. A one-time sign-up link was emailed; it works once.` : a.status === "expired" ? `<b>Approved</b> on ${esc(when)}, but the link has <b>expired</b>.` : a.status === "declined" ? `<b>Declined</b> on ${esc(when)}.` : `An account was <b>created</b> from the approval, but it has since been <b>removed</b>. You can approve it again.`;
    return `<div class="inb-acct"><span class="st">${st}</span><button type="button" class="btn good small" id="inbApprove">${H.icon("check")}<span>${a && (a.status === "approved" || a.status === "opened" || a.status === "expired") ? "Send a new link" : a && a.status === "used" ? "Approve again" : "Approve account"}</span></button>${a && a.status === "declined" ? "" : `<button type="button" class="btn danger small" id="inbDecline">${H.icon("x")}<span>Decline</span></button>`}</div>`;
  }
  async function busy(btn, fn) { const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = "<span>Sending...</span>"; try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = html; } }
  async function sendReply(t, text, btn) {
    text = text.trim(); if (text.length < 2) { H.toast("Write a message first.", "err"); return; }
    try { await busy(btn, () => H.api(`/api/dev/tickets/${t.id}/reply`, { method: "POST", body: { message: text } })); drafts.delete(t.id); composing.delete(t.id); H.toast("Reply emailed to " + t.email + "."); await load(true); } catch (e) { H.toast(e.message, "err"); }
  }
  // Gemini writes a reply to the ticket and types it into the box (never sends it)
  async function aiDraft(t, box, btn) {
    if (box.value.trim().length > 20 && !(await H.dialog({ title: "Replace what you wrote?", message: "The AI draft will replace the text in the box.", ok: "Replace" }))) return;
    const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = "<span>Writing...</span>"; box.classList.add("writing");
    try {
      const d = await H.api(`/api/dev/tickets/${t.id}/draft`, { method: "POST", body: {} });
      box.value = d.text; drafts.set(t.id, d.text); box.focus(); box.setSelectionRange(0, 0); H.toast("Draft written. Read it, edit it, then send.");
    } catch (e) { H.toast(e.message, "err"); }
    finally { btn.disabled = false; btn.innerHTML = html; box.classList.remove("writing"); }
  }
  async function approve(t, btn) {
    if (!(await H.dialog({ title: "Approve this account?", message: `${t.email} will get an email from NEON AI with a one-time sign-up link to create an account (any email or Google account), even though sign-ups are closed. The ticket will be marked resolved.`, ok: "Approve and email" }))) return;
    try { await busy(btn, () => H.api(`/api/dev/tickets/${t.id}/approve`, { method: "POST", body: {} })); H.toast("Approved. The sign-up link was emailed to " + t.email + "."); follow = t.id; await load(true); } catch (e) { H.toast(e.message, "err"); }
  }
  async function setUsage(id, name, full, btn) {
    if (!(await H.dialog({ title: full ? `Give ${name} full usage?` : `Put ${name} back on standard usage?`, message: full ? "They get the full allowance (four times the standard one) straight away, and we email to let them know." : "They go back to the standard allowance (a quarter of full).", ok: full ? "Grant full usage" : "Back to standard" }))) return;
    try { const d = btn ? await busy(btn, () => H.api(`/api/dev/accounts/${id}/usage`, { method: "POST", body: { full } })) : await H.api(`/api/dev/accounts/${id}/usage`, { method: "POST", body: { full } }); H.toast(full ? `${name} has full usage${d.emailed ? " and was emailed" : ""}.` : `${name} is back on standard usage.`); if (btn) await load(true); return true; } catch (e) { H.toast(e.message || "Couldn't change that.", "err"); }
  }
  async function decline(t, btn) {
    const reason = await H.dialog({ title: "Decline this account?", message: `${t.email} will get an email saying we can't create an account right now. You can add a reason (they will see it), or leave it empty.`, input: "", placeholder: "Optional reason", ok: "Decline and email", danger: true });
    if (reason === null || reason === false) return;
    try { await busy(btn, () => H.api(`/api/dev/tickets/${t.id}/decline`, { method: "POST", body: { reason: String(reason).trim() } })); H.toast("Declined. They were emailed."); follow = t.id; await load(true); } catch (e) { H.toast(e.message, "err"); }
  }
  async function act(t, action) {
    try { await H.api("/api/dev/tickets/" + t.id, { method: "POST", body: { action } }); await load(); } catch (e) { H.toast(e.message, "err"); }
  }
  async function markSeen(id) { const t = data.tickets.find((x) => x.id === id); if (!t || t.seen) return; t.seen = true; data.counts.unseen = Math.max(0, data.counts.unseen - 1); H.onCount && H.onCount(data.counts); try { await H.api("/api/dev/tickets/" + id, { method: "POST", body: { action: "seen" } }); } catch {} }
  async function remove(t) {
    if (!(await H.dialog({ title: "Delete this ticket?", message: `${t.ref}: ${t.subject}. This can't be undone.`, ok: "Delete", danger: true }))) return;
    try { await H.api("/api/dev/tickets/" + t.id, { method: "DELETE" }); sel = 0; await load(); H.toast("Ticket deleted."); } catch (e) { H.toast(e.message, "err"); }
  }
  async function load(manual) {
    try { data = await H.api("/api/dev/tickets"); if (follow) { const ft = data.tickets.find((x) => x.id === follow); follow = 0; if (ft) { sel = ft.id; if (!shown().some((t) => t.id === ft.id)) tab = ft.status === "open" ? "open" : "resolved"; } } if (!shown().some((t) => t.id === sel)) sel = 0; H.onCount && H.onCount(data.counts); if (inb && !inb.classList.contains("hidden")) paint(!manual && !inb.dataset.painted); inb && (inb.dataset.painted = "1"); }
    catch (e) { H.toast(e.message, "err"); }
  }
  function openInbox() {
    buildInbox(); delete inb.dataset.painted; inb.classList.remove("hidden", "out"); inb.querySelector("#inbBody").classList.remove("show-detail");
    load().then(() => { const first = shown()[0]; if (first && !sel) { sel = first.id; paint(); } });
    clearInterval(timer); timer = setInterval(() => { if (inb.classList.contains("hidden")) clearInterval(timer); else load(true); }, 30000);
  }
  function closeInbox() { if (!inb) return; clearInterval(timer); inb.classList.add("out"); setTimeout(() => { inb.classList.add("hidden"); inb.classList.remove("out"); }, 240); }

  // Escape closes the top pop-up even when nothing inside it has the focus (a confirmation, if one is showing, closes first)
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return; const dlg = document.getElementById("dialog"); if (dlg && !dlg.classList.contains("hidden")) return;
    if (inb && !inb.classList.contains("hidden") && !inb.classList.contains("out")) { e.stopImmediatePropagation(); closeInbox(); }
    else if (box && !box.classList.contains("hidden") && !box.classList.contains("out")) { e.stopImmediatePropagation(); close(); }
  }, true);

  // ---------- all accounts (dev accounts only) ----------
  let acc = null, accData = null;
  async function accountCount() { try { const d = await H.api("/api/dev/accounts"); accData = d; H.onAccounts && H.onAccounts(d.count); const t = document.getElementById("devAccountsTxt"); if (t) t.textContent = `${d.count} account${d.count === 1 ? "" : "s"} in the system: ${d.email} email, ${d.google} Google`; return d; } catch { return null; } }
  function paintAccounts() {
    const q = (acc.querySelector("#accSearch").value || "").trim().toLowerCase(), list = (accData ? accData.accounts : []).filter((u) => !q || u.username.toLowerCase().includes(q) || (u.email || "").toLowerCase().includes(q));
    acc.querySelector("#accSub").textContent = accData ? `${accData.count} account${accData.count === 1 ? "" : "s"}: ${accData.email} with email, ${accData.google} with Google` : "Loading...";
    acc.querySelector("#accList").innerHTML = list.length ? list.map((u, i) => `<div class="acc-row" style="--i:${Math.min(i, 10)}"><span class="av">${esc(u.username[0] || "?")}</span><span class="mid"><b>${esc(u.username)}</b><small>${u.email ? esc(u.email) : "No email"}${u.email && !u.verified ? " (not verified)" : ""}${u.disabled ? ` <em class="acc-off">Disabled</em>` : ""}${u.fullUsage ? ` <em class="acc-full">Full usage</em>` : ""}</small></span><span class="chip ${u.method.startsWith("Google") ? "g" : ""}">${esc(u.method)}</span><span class="chip">${esc(u.plan)}</span><time>${esc(new Date(u.at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }))}</time>${u.you || u.dev ? `<span class="acc-keep" title="${u.you ? "This is you" : "Developer account"}">${u.you ? "You" : "Dev"}</span>` : `<span class="acc-acts"><button type="button" class="acc-use${u.fullUsage ? " on" : ""}" data-id="${u.id}" aria-label="${u.fullUsage ? "Back to standard usage for" : "Give full usage to"} ${esc(u.username)}" title="${u.fullUsage ? "Full usage (click to go back to standard)" : "Standard usage (click to give full usage)"}">${H.icon("bolt")}</button><button type="button" class="acc-ban${u.disabled ? " on" : ""}" data-id="${u.id}" aria-label="${u.disabled ? "Enable" : "Disable"} ${esc(u.username)}" title="${u.disabled ? "Enable this account" : "Disable this account (signs them out, blocks sign-in)"}">${H.icon("lock")}</button><button type="button" class="acc-del" data-id="${u.id}" aria-label="Remove ${esc(u.username)}" title="Remove account">${H.icon("trash")}</button></span>`}</div>`).join("") : `<p class="inb-empty">${accData ? "No accounts match." : "Loading..."}</p>`;
  }
  async function openAccounts() {
    if (!acc) {
      acc = document.createElement("div"); acc.id = "accounts"; acc.className = "overlay hidden";
      acc.innerHTML = `<div class="card acc-card" role="dialog" aria-modal="true" aria-label="Accounts"><div class="inb-head"><div><h3>Accounts</h3><p class="sup-sub" id="accSub"></p></div><div class="inb-acts"><button type="button" class="icon" id="accX" aria-label="Close">${H.icon("x")}</button></div></div><input id="accSearch" class="acc-search" placeholder="Search by username or email" autocomplete="off"><div class="acc-list" id="accList"></div></div>`;
      document.body.appendChild(acc);
      const closeAcc = () => { acc.classList.add("out"); setTimeout(() => { acc.classList.add("hidden"); acc.classList.remove("out"); }, 240); };
      acc.querySelector("#accX").onclick = closeAcc; acc.onmousedown = (e) => { if (e.target === acc) closeAcc(); };
      acc.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeAcc(); } });
      acc.querySelector("#accSearch").oninput = paintAccounts;
      acc.querySelector("#accList").onclick = async (e) => {
        const use = e.target.closest(".acc-use");
        if (use) {
          const u = accData && accData.accounts.find((x) => String(x.id) === use.dataset.id); if (!u) return;
          if (await setUsage(u.id, u.username, !u.fullUsage, null)) { u.fullUsage = !u.fullUsage; paintAccounts(); }
          return;
        }
        const ban = e.target.closest(".acc-ban");
        if (ban) {
          const u = accData && accData.accounts.find((x) => String(x.id) === ban.dataset.id); if (!u) return;
          const on = !u.disabled;
          if (!(await H.dialog({ title: `${on ? "Disable" : "Enable"} ${u.username}?`, message: on ? "They are signed out straight away and can't sign in to NEON AI or with \"Continue with NEON AI\" until you enable the account again. Nothing is deleted." : "They will be able to sign in again.", ok: on ? "Disable" : "Enable", danger: on }))) return;
          try { await H.api(`/api/dev/accounts/${u.id}/disable`, { method: "POST", body: { disabled: on } }); u.disabled = on; paintAccounts(); H.toast(`${u.username} is ${on ? "disabled" : "enabled"}.`); } catch (err) { H.toast(err.message || "Couldn't change that account.", "err"); }
          return;
        }
        const btn = e.target.closest(".acc-del"); if (!btn) return;
        const u = accData && accData.accounts.find((x) => String(x.id) === btn.dataset.id); if (!u) return;
        const paid = u.plan && u.plan !== "free";
        const typed = await H.dialog({ title: `Remove ${u.username}?`, message: `This permanently deletes the account${u.email ? " (" + u.email + ")" : ""} and ALL of its chats, files and settings. It cannot be undone and they will be signed out at once.${paid ? ` They are on the ${u.plan} plan: a Stripe subscription is NOT cancelled by this, so cancel it in Stripe first or they keep being charged.` : ""} Their support tickets stay. Type the username to confirm.`, input: "", placeholder: u.username, ok: "Remove account", danger: true });
        if (typed === null || typed === false) return;
        if (String(typed).trim().toLowerCase() !== u.username.toLowerCase()) { H.toast("That isn't the username. Nothing was removed.", "err"); return; }
        btn.disabled = true;
        try {
          await H.api(`/api/dev/accounts/${u.id}`, { method: "DELETE", body: { confirm: String(typed).trim() } });
          const row = btn.closest(".acc-row"), h = row.getBoundingClientRect().height;
          const an = row.animate([{ height: h + "px", opacity: 1, filter: "blur(0)", marginBottom: "0px" }, { height: "0px", opacity: 0, filter: "blur(6px)", marginBottom: "-6px", paddingTop: "0px", paddingBottom: "0px" }], { duration: 600, easing: "cubic-bezier(.3, 1.25, .4, 1)", fill: "forwards" });
          row.style.overflow = "hidden"; await an.finished.catch(() => {});
          accData.accounts = accData.accounts.filter((x) => x.id !== u.id); accData.count--; if (u.method.startsWith("Google")) accData.google--; else accData.email--;
          H.onAccounts && H.onAccounts(accData.count); paintAccounts(); accountCount().then(paintAccounts);
          H.toast(`Removed ${u.username}.`);
        } catch (err) { btn.disabled = false; H.toast(err.message || "Couldn't remove that account.", "err"); }
      };
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && acc && !acc.classList.contains("hidden") && !acc.classList.contains("out")) { const dlg = document.getElementById("dialog"); if (dlg && !dlg.classList.contains("hidden")) return; e.stopImmediatePropagation(); closeAcc(); } }, true);
    }
    acc.classList.remove("hidden", "out"); accData = null; paintAccounts(); await accountCount(); paintAccounts(); acc.querySelector("#accSearch").focus({ preventScroll: true });
  }

  // ---------- "Sign in with NEON AI": the registered partner sites and their client secrets (a secret is shown once, here, and stored only as a hash) ----------
  let oa = null;
  async function openOauth() {
    if (!oa) {
      oa = document.createElement("div"); oa.id = "oauthClients"; oa.className = "overlay hidden";
      oa.innerHTML = `<div class="card acc-card oa-card" role="dialog" aria-modal="true" aria-label="Sign in with NEON AI"><div class="inb-head"><div><h3>Sign in with NEON AI</h3><p class="sup-sub" id="oaSub"></p></div><div class="inb-acts"><button type="button" class="icon" id="oaX" aria-label="Close">${H.icon("x")}</button></div></div><div class="acc-list" id="oaList"></div></div>`;
      document.body.appendChild(oa);
      const close = () => { oa.classList.add("out"); setTimeout(() => { oa.classList.add("hidden"); oa.classList.remove("out"); }, 240); };
      oa.querySelector("#oaX").onclick = close; oa.onmousedown = (e) => { if (e.target === oa) close(); };
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && oa && !oa.classList.contains("hidden") && !oa.classList.contains("out")) { const dlg = document.getElementById("dialog"); if (dlg && !dlg.classList.contains("hidden")) return; e.stopImmediatePropagation(); close(); } }, true);
      oa.querySelector("#oaList").onclick = async (e) => {
        const b = e.target.closest(".oa-secret"); if (!b) return;
        const name = b.dataset.name;
        if (!(await H.dialog({ title: `New secret for ${name}?`, message: b.dataset.has === "1" ? "This replaces the current secret. The game's sign-in stops working until you put the new secret into its environment variables." : "You will see the secret once. Copy it straight into the game's environment variables (never into a file in a repository).", ok: "Create secret", danger: b.dataset.has === "1" }))) return;
        try {
          const d = await H.api(`/api/dev/oauth/clients/${encodeURIComponent(b.dataset.id)}/secret`, { method: "POST", body: {} });
          await H.dialog({ title: "Client secret (shown once)", message: "Copy it now, it is selected. It is stored only as a hash and can never be shown again; if you lose it, create a new one.", input: d.secret, ok: "I've copied it", cancel: false });
          paintOauth();
        } catch (err) { H.toast(err.message || "Couldn't create a secret.", "err"); }
      };
    }
    oa.classList.remove("hidden", "out"); oa.querySelector("#oaList").innerHTML = `<p class="inb-empty">Loading...</p>`; paintOauth();
  }
  async function paintOauth() {
    try {
      const d = await H.api("/api/dev/oauth/clients"); oa.querySelector("#oaSub").textContent = `Issuer: ${d.issuer}`;
      oa.querySelector("#oaList").innerHTML = d.clients.map((c, i) => `<div class="oa-row" style="--i:${i}"><div class="oa-top"><b>${esc(c.name)}</b><span class="chip">${esc(c.id)}</span><span class="chip ${c.hasSecret ? "g" : ""}">${c.hasSecret ? "Secret set" : "No secret yet"}</span></div><small>Scopes: ${esc(c.scopes.join(" "))}</small><ul class="oa-uris">${c.redirectUris.map((u) => `<li>${esc(u)}</li>`).join("")}</ul><button type="button" class="btn small oa-secret" data-id="${esc(c.id)}" data-name="${esc(c.name)}" data-has="${c.hasSecret ? 1 : 0}">${H.icon("key")}<span class="lbl">${c.hasSecret ? "Create a new secret" : "Create the secret"}</span></button></div>`).join("") || `<p class="inb-empty">No clients.</p>`;
    } catch (e) { oa.querySelector("#oaList").innerHTML = `<p class="inb-empty">${esc(e.message || "Couldn't load.")}</p>`; }
  }
  window.NeonSupport = { openOauth, openAccounts, accountCount, init(h) { H = h; }, open, openInbox, refreshCount: async () => { try { const d = await H.api("/api/dev/tickets"); H.onCount && H.onCount(d.counts); return d.counts; } catch { return null; } } };
})();
