// Tests for "Continue with Google" in a pop-up window (the pop-up marker cookie and the page the pop-up ends on), against the real server and a fake Google token endpoint.
//   TEST_DATABASE_URL=postgres://user@host:5432/neon_test node tests/google-popup.test.mjs
// The database name must contain "test"; every row made here is prefixed gp_ / gp.
import crypto from "node:crypto";
import http from "node:http";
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

// fake Google token endpoint: returns an id_token for whatever claims the test sets
let claims = null;
const fake = http.createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { if (q.url === "/token") { const jwt = "h." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".s"; r.writeHead(200, { "Content-Type": "application/json" }); return r.end(JSON.stringify({ id_token: jwt })); } r.writeHead(404); r.end(); }); }).listen(0);
await new Promise((r) => fake.on("listening", r));
const PORT = 8200 + Math.floor(Math.random() * 60); let log = "";
const srv = spawn("node", ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATABASE_URL: DB, GEMINI_API_KEY: "", ANTHROPIC_API_KEY: "", RESEND_API_KEY: "", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsec", GOOGLE_TOKEN_URL: `http://localhost:${fake.address().port}/token` }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
for (let i = 0; i < 120 && !/running on/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
if (!/running on/.test(log)) { console.error("server did not start:\n" + log.slice(-1500)); process.exit(1); }
const BASE = `http://localhost:${PORT}`; let ipn = 0; const newIp = () => `10.66.0.${++ipn}`;
async function hit(p, { method = "GET", cookies = {}, body } = {}) {
  const h = { "X-Forwarded-For": newIp() }; if (Object.keys(cookies).length) h.Cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  let payload; if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(BASE + p, { method, headers: h, body: payload, redirect: "manual" }); const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, loc: res.headers.get("location"), setc: res.headers.getSetCookie?.() || [], headers: res.headers };
}
const cookieVal = (r, name) => { for (const c of r.setc) if (c.startsWith(name + "=") && !/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) return decodeURIComponent(c.slice(name.length + 1).split(";")[0]); return null; };
const cleared = (r, name) => r.setc.some((c) => c.startsWith(name + "=") && (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || c.startsWith(name + "=;")));
const msgOf = (html) => { const m = /var m = (\{.*?\});\n/s.exec(html); return m ? JSON.parse(m[1]) : null; };
const claim = (sub, email) => ({ iss: "https://accounts.google.com", aud: "gid", exp: Math.floor(Date.now() / 1000) + 600, sub, email, email_verified: true, picture: "https://example.com/p.png" });
async function cleanup() { await sql("delete from users where username_lc like 'gp\\_%'"); await sql("delete from google_pending"); }
await cleanup();
// an existing account that signs in with Google
const user = (await sql("insert into users(username, username_lc, pass_hash, email, email_norm, email_verified, google_sub, has_password) values('gp_old','gp_old','x','gp.old@example.com','gp.old@example.com',true,'sub-gp-old',false) returning id")).rows[0];
async function startFlow(body = {}) { const s = await hit("/api/auth/google/start", { method: "POST", body }); const state = s.json && s.json.url ? new URL(s.json.url).searchParams.get("state") : null; return { s, state, gs: cookieVal(s, "neon_gs"), gp: cookieVal(s, "neon_gp") }; }

// ================= start =================
{
  const a = await startFlow({}); ok(a.s.status === 200 && !!a.state && a.gs === a.state && a.gp === null, "start without a pop-up id sets only the state cookie");
  const id = rand(12), b = await startFlow({ popup: id }); const raw = b.s.setc.find((c) => c.startsWith("neon_gp="));
  ok(b.gp === id && /HttpOnly/i.test(raw) && /SameSite=Lax/i.test(raw) && /Path=\/api\/auth/i.test(raw), "start with a pop-up id sets an HttpOnly, SameSite=Lax cookie limited to /api/auth");
  for (const bad of ["short", "x".repeat(80), "<script>alert(1)</script>", "has space here", "a;b;c;d;e;f;g;h"]) { const r = await startFlow({ popup: bad }); ok(r.gp === null, `a bad pop-up id (${bad.slice(0, 18)}) is ignored`); }
  const c = await startFlow({ popup: 12345678 }); ok(c.gp === null, "a non-string pop-up id is ignored");
}
// ================= callback in the pop-up =================
{
  const id = rand(12), f = await startFlow({ popup: id, remember: true }); claims = claim("sub-gp-old", "gp.old@example.com");
  const r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs, neon_gp: f.gp } });
  const m = msgOf(r.text);
  ok(r.status === 200 && /text\/html/.test(r.headers.get("content-type")) && !r.loc, "signing in through the pop-up ends on a page, not a redirect");
  ok(m && m.id === id && m.ok === true && m.created === false, "the page tells the original tab: ok, same id, not a new account");
  ok(/new BroadcastChannel\("neon-google"\)/.test(r.text) && /localStorage\.setItem\("neon-google-msg"/.test(r.text) && /window\.close\(\)/.test(r.text), "...through a BroadcastChannel, with localStorage as a backup, and then closes itself");
  ok(!!cookieVal(r, "neon_sid"), "the session cookie is set (the original tab shares it)"); ok(cleared(r, "neon_gp") && cleared(r, "neon_gs"), "the one-use cookies are cleared");
  ok(r.headers.get("cache-control") === "no-store" && (r.text.match(/<script>/g) || []).length === 1, "the page isn't cached and has a single script");
  const sid = cookieVal(r, "neon_sid"); const me = await hit("/api/me", { cookies: { neon_sid: sid } }); ok(me.status === 200 && me.json.user.username === "gp_old", "that session really is the account's");
}
{
  // the same sign-in WITHOUT the pop-up cookie still redirects as before
  const f = await startFlow({}); claims = claim("sub-gp-old", "gp.old@example.com");
  const r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs } }); ok(r.status === 302 && r.loc === "/" && !!cookieVal(r, "neon_sid"), "without the pop-up cookie the full-page flow is unchanged (302 to /)");
}
// ================= errors in the pop-up =================
{
  const id = rand(12); let f = await startFlow({ popup: id });
  let r = await hit(`/api/auth/google/callback?error=access_denied&state=${f.state}`, { cookies: { neon_gs: f.gs, neon_gp: f.gp } }); let m = msgOf(r.text);
  ok(r.status === 200 && m && m.id === id && m.error === "Google sign-in was cancelled." && !m.ok && !cookieVal(r, "neon_sid"), "cancelling in Google reports 'cancelled' to the original tab (no session)");
  f = await startFlow({ popup: id }); claims = claim("sub-gp-nobody", "gp.nobody@example.com");
  r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs, neon_gp: f.gp } }); m = msgOf(r.text);
  ok(m && /no NEON AI account/i.test(m.error) && !cookieVal(r, "neon_sid"), "a Google account with no NEON AI account is reported (sign-in never creates one)");
  f = await startFlow({}); r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs } }); ok(r.status === 302 && /auth_error=/.test(r.loc), "...and still redirects with ?auth_error= without the pop-up cookie");
  r = await hit(`/api/auth/google/callback?state=wrong&code=abc`, { cookies: { neon_gs: "wrong", neon_gp: id } }); m = msgOf(r.text); ok(m && /expired/i.test(m.error), "an expired or unknown state is reported to the pop-up's opener");
  f = await startFlow({ popup: id }); r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs, neon_gp: "<script>alert(1)</script>" } }); ok(r.status === 302, "a tampered pop-up cookie is not trusted (falls back to the redirect)");
  await sql("update users set disabled_at = now() where id = $1", [user.id]); f = await startFlow({ popup: id }); claims = claim("sub-gp-old", "gp.old@example.com");
  r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs, neon_gp: f.gp } }); m = msgOf(r.text); ok(m && /disabled/i.test(m.error) && !cookieVal(r, "neon_sid"), "a disabled account is refused in the pop-up too");
  await sql("update users set disabled_at = null where id = $1", [user.id]);
}
// ================= creating an account through the pop-up =================
{
  const id = rand(12), f = await startFlow({ popup: id, username: "gp_newbie", password: "longpassword1", agree: true }); claims = claim("sub-gp-new", "gp.new@example.com");
  ok(f.s.status === 200 && f.gp === id, "sign-up through the pop-up starts as usual");
  const r = await hit(`/api/auth/google/callback?state=${f.state}&code=abc`, { cookies: { neon_gs: f.gs, neon_gp: f.gp } }); const m = msgOf(r.text);
  ok(m && m.ok === true && m.created === true && m.id === id && !!cookieVal(r, "neon_sid"), "the new account is created and the original tab is told it's new");
  ok((await sql("select google_sub, email from users where username_lc = 'gp_newbie'")).rows[0]?.google_sub === "sub-gp-new", "the account exists and is linked to the Google account");
  const dup = await startFlow({ popup: id, username: "gp_newbie", password: "longpassword1", agree: true }); ok(dup.s.status === 409, "the username check still happens before the pop-up goes to Google");
  const noAgree = await hit("/api/auth/google/start", { method: "POST", body: { popup: id, username: "gp_other", password: "longpassword1" } }); ok(noAgree.status === 400, "and so does the Terms tick");
}
srv.kill(); fake.close(); await cleanup(); await db.end();
console.log(fails ? `${fails} FAILED` : "ALL GOOGLE POP-UP TESTS PASSED"); process.exit(fails ? 1 : 0);
