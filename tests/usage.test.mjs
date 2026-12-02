// Tests for open sign-ups, the 4x smaller usage limits, the "More usage" ticket and full-usage grants.
//   TEST_DATABASE_URL=postgres://user@host:5432/neon_test node tests/usage.test.mjs
// Starts the real server against a DISPOSABLE database (its name must contain "test"); all rows it makes are prefixed ut_.
import crypto from "node:crypto";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB = process.env.TEST_DATABASE_URL || "";
if (!DB || !/test/i.test(new URL(DB).pathname)) { console.error("Set TEST_DATABASE_URL to a disposable database whose name contains 'test'."); process.exit(2); }
let fails = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const db = new pg.Client({ connectionString: DB }); await db.connect(); const sql = (t, p) => db.query(t, p);
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const rand = (n = 24) => crypto.randomBytes(n).toString("base64url");

const servers = [];
async function boot(port, env = {}) {
  let log = "";
  const p = spawn("node", ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATABASE_URL: DB, GEMINI_API_KEY: "", ANTHROPIC_API_KEY: "", RESEND_API_KEY: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => (log += d)); p.stderr.on("data", (d) => (log += d)); servers.push(p);
  for (let i = 0; i < 120 && !/running on/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
  if (!/running on/.test(log)) { console.error("server did not start:\n" + log.slice(-1500)); process.exit(1); }
  return { port, base: `http://localhost:${port}`, log: () => log };
}
let ipn = 0; const newIp = () => `10.88.${Math.floor(++ipn / 250)}.${ipn % 250 + 1}`;
async function hit(srv, p, { method = "GET", token, body, ip } = {}) {
  const h = { "X-Forwarded-For": ip || newIp() }; if (token) h.Cookie = "neon_sid=" + token; let payload; if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(srv.base + p, { method, headers: h, body: payload, redirect: "manual" }); const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}
async function cleanup() { await sql("delete from users where username_lc like 'ut\\_%' or email_norm = 'strydomadam321@gmail.com'"); await sql("delete from support_tickets where email like '%@ut.test'"); await sql("delete from signup_approvals where email_norm like '%@ut.test'"); }
await cleanup();
async function mkUser(name, o = {}) {
  const username = "ut_" + name, email = o.email === undefined ? `${name}@ut.test` : o.email;
  const r = await sql("insert into users(username, username_lc, pass_hash, email, email_norm, email_verified, plan, full_usage, plan_chosen) values($1,$2,'x',$3,$3,true,$4,$5,true) returning id", [username, username.toLowerCase(), email, o.plan || "free", !!o.full]);
  const token = rand(32); await sql("insert into sessions(token_hash, user_id, expires_at) values($1,$2, now() + interval '1 day')", [sha(token), r.rows[0].id]);
  return { id: r.rows[0].id, username, token, email };
}
const setUsage = (u, gemini = 0, claude = 0) => sql(`insert into usage_window(user_id, started_at, gemini_tokens, claude_msgs) values($1, now(), $2, $3) on conflict (user_id) do update set started_at = now(), gemini_tokens = $2, claude_msgs = $3`, [u.id, gemini, claude]);
const chat = (srv, u, model = "gemini-3.5-flash-lite") => hit(srv, "/api/chat", { method: "POST", token: u.token, body: { messages: [{ role: "user", text: "hi" }], model } });
const isLimit = (r) => r.status === 403 && r.json && r.json.usageLimit === true;

const A = await boot(8100 + Math.floor(Math.random() * 40));
const dev = await mkUser("dev", { email: "strydomadam321@gmail.com" }), sam = await mkUser("sam"), plus = await mkUser("plus", { plan: "plus" });

// ================= sign-ups are open =================
{
  const c = (await hit(A, "/api/config")).json;
  ok(c.signupsOpen === true, "sign-ups are open by default");
  const s = await hit(A, "/api/signup/start", { method: "POST", body: { username: "ut_newbie", password: "longpassword1", email: "newbie@ut.test", agree: true } });
  ok(s.status !== 403 && !(s.json && s.json.field === "closed"), "the sign-up form is no longer refused as closed (it gets as far as needing email delivery: " + s.status + ")");
  const g = await hit(A, "/api/auth/google/start", { method: "POST", body: { username: "ut_gnewbie", password: "longpassword1", agree: true } });
  ok(!(g.status === 403 && g.json && g.json.field === "closed"), "the Google sign-up path isn't refused as closed either");
  const l = await hit(A, "/?signup=" + "f".repeat(48)); ok(l.status === 200 || l.status === 302, "an old approval link just opens the site now (no 404 page)");
  const B = await boot(A.port + 41, { SIGNUPS_OPEN: "0" });
  const cb = (await hit(B, "/api/config")).json; ok(cb.signupsOpen === false, "SIGNUPS_OPEN=0 closes them again");
  const sb = await hit(B, "/api/signup/start", { method: "POST", body: { username: "ut_newbie", password: "longpassword1", email: "newbie@ut.test", agree: true } }); ok(sb.status === 403 && sb.json.field === "closed", "...and the closed message comes back");
  B.log(); servers.pop().kill();
}
// ================= the new, smaller limits =================
{
  const c = (await hit(A, "/api/config")).json;
  ok(c.freeTokens === 6250 && c.plusClaudeMsgs === 50 && c.fullFreeTokens === 25000, "config: Free standard 6,250 tokens (a quarter of 25,000), full 25,000; Plus keeps 50 Claude messages");
  ok(c.plans.find((p) => p.id === "free").gemini === "6,250 tokens / 12h", "the Free plan text shows 6,250");
  const me = (await hit(A, "/api/me", { token: sam.token })).json;
  ok(me.plan.limits.gemini === 6250 && me.plan.limits.claude === 50 && me.plan.limits.full === false && me.user.email === "sam@ut.test", "/api/me gives the account its own limits (and its email, for prefilling the request form)");
  await setUsage(sam, 6249); const a = await chat(A, sam); ok(!isLimit(a), "at 6,249 tokens a Free user can still chat");
  await setUsage(sam, 6250); const b = await chat(A, sam);
  ok(isLimit(b) && b.json.full === false && b.json.upgrade === true && !!b.json.resetAt && /6,250/.test(b.json.error) && /More usage/.test(b.json.error), "at 6,250 they're blocked: the answer says so, mentions the More usage button, and carries the reset time");
  await setUsage(sam, 24000); ok(isLimit(await chat(A, sam)), "the old 25,000 limit no longer applies to them");
  await setUsage(plus, 0, 49); ok(!isLimit(await chat(A, plus, "claude-sonnet-5-5")), "Plus: 49 Claude messages is still fine");
  await setUsage(plus, 0, 50); const p50 = await chat(A, plus, "claude-sonnet-5-5"); ok(isLimit(p50) && /50 Claude messages/.test(p50.json.error) && p50.json.full === true && !/More usage/.test(p50.json.error), "Plus: the Claude limit is still 50, and the answer doesn't offer a request that wouldn't change it");
  ok((await hit(A, "/api/me", { token: plus.token })).json.plan.limits.claude === 50, "Plus accounts report 50 Claude messages");
  await setUsage(dev, 999999); ok(!isLimit(await chat(A, dev)), "dev accounts are never limited");
  // an account that was approved in the beta gets the same new limit as everyone
  const beta = await mkUser("beta"); await sql("insert into signup_approvals(email_norm, email, status, expires_at) values('beta@ut.test','beta@ut.test','used', now() + interval '1 day') on conflict do nothing");
  ok((await hit(A, "/api/me", { token: beta.token })).json.plan.limits.gemini === 6250 && (await hit(A, "/api/me", { token: beta.token })).json.plan.limits.full === false, "a beta-approved account keeps its account and gets the same standard limit");
}
// ================= the "More usage" ticket =================
let ticketId;
{
  const t = await hit(A, "/api/support", { method: "POST", token: sam.token, body: { name: "Sam", email: "sam@ut.test", category: "usage", subject: "Request for more usage", message: "I use NEON AI for homework and keep running out." } });
  ok(t.status === 200 && /NEON-\d+/.test(t.json.ref), "a signed-in user can send a 'More usage' ticket"); ticketId = Number(t.json.ref.split("-")[1]);
  ok((await sql("select category, user_id from support_tickets where id = $1", [ticketId])).rows[0].category === "usage" && (await sql("select user_id from support_tickets where id = $1", [ticketId])).rows[0].user_id === sam.id, "it's stored with the usage category and linked to their account");
  const anon = await hit(A, "/api/support", { method: "POST", body: { name: "Sam", email: "sam@ut.test", category: "usage", subject: "Please more", message: "Not signed in when I sent this." } }); const anonId = Number(anon.json.ref.split("-")[1]);
  const l = (await hit(A, "/api/dev/tickets", { token: dev.token })).json;
  const row = l.tickets.find((x) => x.id === ticketId), arow = l.tickets.find((x) => x.id === anonId);
  ok(row.category === "More usage" && row.usage && row.usage.id === sam.id && row.usage.username === "ut_sam" && row.usage.full === false, "the dev inbox shows it as 'More usage' with the account it belongs to");
  ok(arow.usage && arow.usage.id === sam.id, "a ticket sent signed out still finds the account by email");
  ok(l.signupsOpen === true, "the inbox knows sign-ups are open (so it can hide the approve buttons)");
}
// ================= granting full usage =================
{
  ok((await hit(A, `/api/dev/accounts/${sam.id}/usage`, { method: "POST", token: sam.token, body: { full: true } })).status === 403, "a normal account can't grant itself full usage");
  ok((await hit(A, `/api/dev/accounts/${sam.id}/usage`, { method: "POST", body: { full: true } })).status === 401, "signed-out visitors can't either");
  const g = await hit(A, `/api/dev/accounts/${sam.id}/usage`, { method: "POST", token: dev.token, body: { full: true } }); ok(g.status === 200 && g.json.full === true, "a dev can grant full usage");
  ok(/got full usage/.test(A.log()), "the grant is logged");
  const me = (await hit(A, "/api/me", { token: sam.token })).json; ok(me.plan.limits.gemini === 25000 && me.plan.limits.claude === 50 && me.plan.limits.full === true, "their Gemini limit is now the full 25,000 (Claude stays 50)");
  await setUsage(sam, 6250); ok(!isLimit(await chat(A, sam)), "6,250 tokens no longer blocks them");
  await setUsage(sam, 25000); const b = await chat(A, sam); ok(isLimit(b) && b.json.full === true && /25,000/.test(b.json.error) && !/More usage/.test(b.json.error), "at 25,000 they're blocked, and the message no longer offers to ask for more");
  const l = (await hit(A, "/api/dev/tickets", { token: dev.token })).json; ok(l.tickets.find((x) => x.id === ticketId).usage.full === true, "the inbox now shows 'full usage'");
  const acc = (await hit(A, "/api/dev/accounts", { token: dev.token })).json.accounts.find((a) => a.username === "ut_sam"); ok(acc.fullUsage === true, "the accounts list marks it");
  const r = await hit(A, `/api/dev/accounts/${sam.id}/usage`, { method: "POST", token: dev.token, body: { full: false } }); ok(r.status === 200, "a dev can put them back on standard");
  await setUsage(sam, 6250); ok(isLimit(await chat(A, sam)), "...and the standard limit applies again");
  ok((await hit(A, `/api/dev/accounts/999999/usage`, { method: "POST", token: dev.token, body: { full: true } })).status === 404, "an unknown account is a 404");
}
// ================= wording in the policies =================
{
  const terms = fs.readFileSync(path.join(ROOT, "legal/terms.html"), "utf8"), priv = fs.readFileSync(path.join(ROOT, "legal/privacy.html"), "utf8"), src = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  ok(/ask us for a higher allowance/.test(terms) && /higher allowance/.test(priv), "the terms and privacy policy mention asking for a higher allowance");
  ok(/LEGAL_VERSION = "2026-12-02\.1"/.test(src), "LEGAL_VERSION was bumped");
}

for (const s of servers) s.kill(); await cleanup(); await db.end();
console.log(fails ? `${fails} FAILED` : "ALL USAGE TESTS PASSED"); process.exit(fails ? 1 : 0);
