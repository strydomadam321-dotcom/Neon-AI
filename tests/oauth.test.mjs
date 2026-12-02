// Tests for "Continue with NEON AI" (oidc.js). They start the real server against a DISPOSABLE Postgres database:
//   TEST_DATABASE_URL=postgres://user@host:5432/neon_test node tests/oauth.test.mjs
// The database name must contain "test" (the tests insert and delete their own rows, all prefixed oat_ / oat-).
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import bcrypt from "bcryptjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB = process.env.TEST_DATABASE_URL || "";
if (!DB || !/test/i.test(new URL(DB).pathname)) { console.error("Set TEST_DATABASE_URL to a disposable database whose name contains 'test'."); process.exit(2); }
let fails = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const db = new pg.Client({ connectionString: DB }); await db.connect(); const sql = (t, p) => db.query(t, p);
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const rand = (n = 24) => crypto.randomBytes(n).toString("base64url");
const b64d = (s) => Buffer.from(s, "base64url").toString("utf8");

// ---------- start the server ----------
const PORT = 7900 + Math.floor(Math.random() * 90), ISSUER = `http://localhost:${PORT}`, BASE = ISSUER;
const R1 = "https://clash-of-strudels.freestudyresources.org/auth/neon/callback", R2 = "http://localhost:5173/auth/neon/callback";
let log = "";
const srv = spawn("node", ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATABASE_URL: DB, OIDC_ISSUER: ISSUER, GEMINI_API_KEY: "", ANTHROPIC_API_KEY: "", RESEND_API_KEY: "" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
for (let i = 0; i < 120 && !/running on/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
if (!/running on/.test(log)) { console.error("server did not start:\n" + log.slice(-1500)); process.exit(1); }

// ---------- helpers ----------
async function cleanup() { await sql("delete from users where username_lc like 'oat\\_%' or email_norm = 'strydomadam321@gmail.com'"); await sql("delete from oauth_clients where client_id like 'oat-%'"); await sql("delete from oauth_requests"); await sql("update oauth_clients set secret_hash = null where client_id = 'clash-of-strudels'"); }
await cleanup();
let ipn = 0; const newIp = () => `10.77.${Math.floor(++ipn / 250)}.${ipn % 250 + 1}`;
const jarHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
function absorb(jar, res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === "") delete jar[k]; else jar[k] = v; } }
async function hit(p, { method = "GET", jar = {}, headers = {}, body, form, ip } = {}) {
  const h = { "X-Forwarded-For": ip || "10.99.0.1", ...headers }; if (Object.keys(jar).length) h.Cookie = jarHeader(jar);
  let payload; if (form) { h["Content-Type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); } else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(BASE + p, { method, headers: h, body: payload, redirect: "manual" });
  absorb(jar, res); const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json, loc: res.headers.get("location"), setc: res.headers.getSetCookie?.() || [] };
}
const rawHost = (p, host) => new Promise((resolve, reject) => { const r = http.request({ host: "127.0.0.1", port: PORT, path: p, headers: { Host: host } }, (res) => { let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, text: t })); }); r.on("error", reject); r.end(); });
async function mkUser(name, o = {}) {
  const username = "oat_" + name, email = o.email === undefined ? null : o.email;
  const hash = o.password ? await bcrypt.hash(o.password, 4) : "x";
  const r = await sql("insert into users(username, username_lc, pass_hash, email, email_norm, email_verified, avatar) values($1,$2,$3,$4,$4,$5,$6) returning id, public_id", [username, username.toLowerCase(), hash, email, !!email && o.verified !== false, o.avatar || null]);
  const token = rand(32); await sql("insert into sessions(token_hash, user_id, expires_at) values($1,$2, now() + interval '1 day')", [sha(token), r.rows[0].id]);
  return { id: r.rows[0].id, pid: r.rows[0].public_id, username, token, jar: () => ({ neon_sid: token }) };
}
const pkce = () => { const verifier = rand(48); return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") }; };
function params(o = {}) {
  const k = pkce(), d = { response_type: "code", client_id: "clash-of-strudels", redirect_uri: R1, scope: "openid profile", state: rand(12), nonce: rand(12), code_challenge: k.challenge, code_challenge_method: "S256", ...o };
  for (const key of Object.keys(d)) if (d[key] === undefined) delete d[key];
  return { q: new URLSearchParams(d).toString(), verifier: k.verifier, state: d.state, nonce: d.nonce, d };
}
const csrfOf = (html) => (/name="csrf" value="([0-9a-f]{64})"/.exec(html) || [])[1];
const codeOf = (loc) => new URL(loc).searchParams.get("code");
// the whole browser dance for a signed-in user: authorize, consent page, press Allow
async function flow(jar, o = {}, ip) {
  const pr = params(o), a = await hit("/oauth/authorize?" + pr.q, { jar, ip });
  const out = { pr, a, verifier: pr.verifier, state: pr.state, nonce: pr.nonce };
  if (a.status !== 302 || a.loc !== "/oauth/continue") return { ...out, final: a };
  const c = await hit("/oauth/continue", { jar, ip }); out.c = c;
  if (c.status === 302) return { ...out, final: c, consent: false };                    // consent was remembered: straight to the app
  const d = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf: csrfOf(c.text), decision: o.decision || "allow" } });
  return { ...out, final: d, consent: true, d, csrf: csrfOf(c.text) };
}
let secret = null;
const tokenReq = (extra = {}, { ip, basic, id = "clash-of-strudels", sec } = {}) => {
  const headers = {}, form = { grant_type: "authorization_code", ...extra };
  if (basic) headers.Authorization = "Basic " + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(sec ?? secret)}`).toString("base64"); else { form.client_id = id; form.client_secret = sec ?? secret; }
  return hit("/oauth/token", { method: "POST", form, headers, ip });
};
async function exchange(f, extra = {}, opt = {}) { return tokenReq({ code: codeOf(f.final.loc), redirect_uri: R1, code_verifier: f.verifier, ...extra }, opt); }
let jwks = null;
function verifyIdToken(jwt, { iss = ISSUER, aud = "clash-of-strudels", nonce, now = Date.now() / 1000 } = {}) {
  const [h, p, s] = jwt.split("."), head = JSON.parse(b64d(h)), c = JSON.parse(b64d(p));
  if (head.alg !== "RS256") throw new Error("alg"); const jwk = jwks.keys.find((k) => k.kid === head.kid); if (!jwk) throw new Error("kid");
  if (!crypto.verify("sha256", Buffer.from(h + "." + p), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"))) throw new Error("signature");
  if (c.iss !== iss) throw new Error("iss"); if (c.aud !== aud) throw new Error("aud"); if (!(c.exp > now)) throw new Error("exp"); if (nonce !== undefined && c.nonce !== nonce) throw new Error("nonce");
  return c;
}
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const sessionCookieOf = async (u) => u.jar();

// ---------- accounts ----------
const dev = await (async () => { const r = await sql("insert into users(username, username_lc, pass_hash, email, email_norm, email_verified) values('oat_dev','oat_dev','x','strydomadam321@gmail.com','strydomadam321@gmail.com',true) returning id"); const token = rand(32); await sql("insert into sessions(token_hash,user_id,expires_at) values($1,$2, now() + interval '1 day')", [sha(token), r.rows[0].id]); return { id: r.rows[0].id, jar: () => ({ neon_sid: token }) }; })();
const alice = await mkUser("alice", { email: "oat.alice@example.com", avatar: "https://example.com/a.png", password: "correct horse battery" });
const bob = await mkUser("bob");                                          // no email, no avatar
const plain = await mkUser("plain", { email: "oat.plain@example.com" });

// ================= 1. discovery, keys, secrets =================
{
  const d = await hit("/.well-known/openid-configuration", { ip: newIp() });
  ok(d.status === 200 && d.json.issuer === ISSUER && d.json.authorization_endpoint === ISSUER + "/oauth/authorize" && d.json.token_endpoint === ISSUER + "/oauth/token" && d.json.jwks_uri === ISSUER + "/.well-known/jwks.json" && d.json.userinfo_endpoint === ISSUER + "/oauth/userinfo", "discovery document lists the issuer, authorize, token, userinfo and JWKS URLs");
  ok(d.json.code_challenge_methods_supported.join() === "S256" && d.json.id_token_signing_alg_values_supported.join() === "RS256" && d.json.response_types_supported.join() === "code", "it advertises code flow, PKCE S256 only and RS256");
  const j = await hit("/.well-known/jwks.json", { ip: newIp() }); jwks = j.json;
  ok(j.status === 200 && jwks.keys.length >= 1 && jwks.keys[0].kty === "RSA" && jwks.keys[0].alg === "RS256" && jwks.keys[0].use === "sig" && !!jwks.keys[0].kid && !!jwks.keys[0].n && !!jwks.keys[0].e, "the JWKS publishes an RS256 public key with a kid");
  ok(!("d" in jwks.keys[0]) && !("p" in jwks.keys[0]) && !("q" in jwks.keys[0]), "the JWKS contains no private key parts");
  ok((await hit("/.well-known/jwks.json", { ip: newIp() })).json.keys[0].kid === jwks.keys[0].kid, "the key id is stable between requests");
  ok((await hit("/oauth/token", { ip: newIp() })).status === 404, "GET /oauth/token is not a route");
}
// ================= 2. only the canonical host =================
{
  const a = await rawHost("/.well-known/openid-configuration", "evil.example"), b = await rawHost("/oauth/authorize?" + params().q, "neon-ai-hxvq.onrender.com"), c = await rawHost("/.well-known/jwks.json", "evil.example"), d = await rawHost("/oauth/userinfo", "evil.example");
  ok([a, b, c, d].every((x) => x.status === 404), "discovery, JWKS, authorize and userinfo answer 404 on any other hostname");
  const e = await rawHost("/.well-known/openid-configuration", `localhost:${PORT}`); ok(e.status === 200, "...and 200 on the canonical host");
}
// ================= 3. client secrets (shown once, stored hashed, dev only) =================
{
  const ip = newIp();
  ok((await hit("/api/dev/oauth/clients", { ip })).status === 401, "client list: signed-out visitors get 401");
  ok((await hit("/api/dev/oauth/clients", { jar: alice.jar(), ip })).status === 403, "client list: a normal account gets 403");
  ok((await hit("/api/dev/oauth/clients/clash-of-strudels/secret", { method: "POST", jar: alice.jar(), body: {}, ip })).status === 403, "creating a secret: a normal account gets 403");
  const l = await hit("/api/dev/oauth/clients", { jar: dev.jar(), ip }), c = l.json.clients.find((x) => x.id === "clash-of-strudels");
  ok(l.status === 200 && c && c.name === "Clash of Strudels" && c.redirectUris.includes(R1) && c.redirectUris.includes(R2) && c.hasSecret === false && JSON.stringify(c.scopes) === JSON.stringify(["openid", "profile"]), "the clash-of-strudels client is registered with both redirect URIs, openid+profile only, and no secret yet");
  ok(!/secret_hash|"secret"/.test(l.text), "the client list never contains a secret or hash");
  const t0 = await tokenReq({ code: "x", redirect_uri: R1, code_verifier: rand(48) }, { ip, sec: "nas_whatever" }); ok(t0.status === 401 && t0.json.error === "invalid_client", "before a secret exists, the token endpoint refuses the client");
  const s1 = await hit("/api/dev/oauth/clients/clash-of-strudels/secret", { method: "POST", jar: dev.jar(), body: {}, ip }); secret = s1.json.secret;
  const row = (await sql("select secret_hash from oauth_clients where client_id = 'clash-of-strudels'")).rows[0];
  ok(s1.status === 200 && /^nas_[A-Za-z0-9_-]{40,}$/.test(secret) && s1.headers.get("cache-control") === "no-store", "a dev gets a strong secret, uncached");
  ok(row.secret_hash === sha(secret) && row.secret_hash !== secret && !JSON.stringify(row).includes(secret), "only a hash of it is stored");
  ok((await hit("/api/dev/oauth/clients", { jar: dev.jar(), ip })).json.clients.find((x) => x.id === "clash-of-strudels").hasSecret === true && !(await hit("/api/dev/oauth/clients", { jar: dev.jar(), ip })).text.includes(secret), "afterwards the list only says 'secret set' and never shows it again");
  const old = secret; const s2 = await hit("/api/dev/oauth/clients/clash-of-strudels/secret", { method: "POST", jar: dev.jar(), body: {}, ip }); secret = s2.json.secret;
  ok(secret !== old, "creating a new secret gives a different one");
  const f = await flow(alice.jar(), {}, ip); const t = await exchange(f, {}, { ip, sec: old }); ok(t.status === 401 && t.json.error === "invalid_client", "the old secret stops working at once");
  await sql("delete from oauth_consents where user_id = $1", [alice.id]);
}
// ================= 4. the happy path, claims, sub =================
let happy;
{
  const ip = newIp(); const f = await flow(alice.jar(), { scope: "openid profile" }, ip);
  ok(f.a.status === 302 && f.a.loc === "/oauth/continue" && f.consent === true, "signed in: authorize goes to the consent step");
  ok(f.c.status === 200 && f.c.text.includes("Clash of Strudels") && f.c.text.includes("oat_alice") && f.c.text.includes("Your username and profile picture") && !f.c.text.includes("email address"), "the consent page names the app and the user, and lists only what was asked");
  ok(f.c.headers.get("cache-control") === "no-store" && /frame-ancestors 'none'/.test(f.c.headers.get("content-security-policy") || "") && f.c.headers.get("x-frame-options") === "DENY" && !/<script/i.test(f.c.text), "the consent page can't be framed or cached and has no scripts");
  ok(f.final.status === 302 && f.final.loc.startsWith(R1 + "?"), "Allow redirects to the registered address");
  const u = new URL(f.final.loc);
  ok(u.searchParams.get("state") === f.state && u.searchParams.get("iss") === ISSUER && !!u.searchParams.get("code"), "state is echoed, iss is included, and a code is issued");
  const t = await exchange(f, {}, { ip }); happy = { f, t };
  ok(t.status === 200 && t.json.token_type === "Bearer" && t.json.expires_in === 600 && t.headers.get("cache-control") === "no-store" && !!t.json.id_token && !!t.json.access_token, "the token endpoint returns an ID token and an access token (uncached)");
  const c = verifyIdToken(t.json.id_token, { nonce: f.nonce });
  ok(c.sub === alice.pid && c.aud === "clash-of-strudels" && c.iss === ISSUER && c.exp - c.iat === 600 && c.nonce === f.nonce && typeof c.auth_time === "number", "the ID token verifies against the JWKS (iss, aud, exp 10 min, nonce, auth_time)");
  ok(c.preferred_username === "oat_alice" && c.picture === "https://example.com/a.png" && !("email" in c) && !("email_verified" in c) && !("plan" in c), "profile claims are present; email and plan are not");
  const head = JSON.parse(b64d(t.json.id_token.split(".")[0])); ok(head.alg === "RS256" && head.typ === "JWT" && head.kid === jwks.keys[0].kid, "the header has alg RS256 and the kid of a published key");
  const ui = await hit("/oauth/userinfo", { headers: { Authorization: "Bearer " + t.json.access_token }, ip }); ok(ui.status === 200 && ui.json.sub === alice.pid && ui.json.preferred_username === "oat_alice" && !("email" in ui.json), "userinfo returns the same sub and profile claims");
  ok(/^[0-9a-f-]{36}$/.test(c.sub) && c.sub !== String(alice.id), "sub is a random uuid (public_id), not the database number");
  await sql("update users set username = 'oat_Alice2', username_lc = 'oat_alice2' where id = $1", [alice.id]);
  const f2 = await flow(alice.jar(), {}, ip), t2 = await exchange(f2, {}, { ip }); ok(verifyIdToken(t2.json.id_token).sub === alice.pid && verifyIdToken(t2.json.id_token).preferred_username === "oat_Alice2", "sub stays the same when the username changes");
  await sql("update users set username = 'oat_alice', username_lc = 'oat_alice' where id = $1", [alice.id]);
  const fb = await flow(bob.jar(), {}, ip), tb = await exchange(fb, {}, { ip }), cb = verifyIdToken(tb.json.id_token);
  ok(cb.sub === bob.pid && cb.sub !== c.sub && !("picture" in cb) && !("email" in cb), "another user gets a different sub; no avatar and no email means neither claim");
}
// ================= 5. consent is remembered; prompts =================
{
  const ip = newIp(); const f = await flow(alice.jar(), {}, ip);
  ok(f.consent === false && f.final.status === 302 && f.final.loc.startsWith(R1 + "?") && !!codeOf(f.final.loc), "after Allow once, the same access skips the consent page");
  const g = await flow(alice.jar(), { prompt: "consent" }, ip); ok(g.consent === true, "prompt=consent shows it again");
  await hit("/oauth/continue", { jar: alice.jar(), ip }).catch(() => {});
  const h = params({ prompt: "none" }); const jar = {}; const r = await hit("/oauth/authorize?" + h.q, { jar, ip });
  ok(r.status === 302 && r.loc.startsWith(R1 + "?") && new URL(r.loc).searchParams.get("error") === "login_required" && new URL(r.loc).searchParams.get("state") === h.state, "prompt=none while signed out returns login_required with the state");
}
// ================= 6. signed out: log in, then resume =================
{
  const ip = newIp(), jar = {}, pr = params();
  const a = await hit("/oauth/authorize?" + pr.q, { jar, ip });
  ok(a.status === 302 && a.loc === "/?oauth=1", "signed out: authorize sends the person to the normal sign-in screen");
  const ck = a.setc.find((c) => c.startsWith("neon_oauth=")) || ""; ok(/HttpOnly/i.test(ck) && /SameSite=Lax/i.test(ck), "the pending request lives in an HttpOnly, SameSite=Lax cookie (an opaque id, not a URL)");
  const c1 = await hit("/oauth/continue", { jar, ip }); ok(c1.status === 302 && c1.loc === "/?oauth=1", "/oauth/continue without a session goes back to sign-in");
  const login = await hit("/api/login", { method: "POST", jar, body: { username: "oat_alice", password: "correct horse battery" }, ip }); ok(login.status === 200 && !!jar.neon_sid, "the person signs in with the normal login");
  await sql("delete from oauth_consents where user_id = $1", [alice.id]);
  const c2 = await hit("/oauth/continue", { jar, ip }); ok(c2.status === 200 && c2.text.includes("Clash of Strudels") && !!csrfOf(c2.text), "after sign-in, /oauth/continue resumes the same request at the consent page");
  const d = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf: csrfOf(c2.text), decision: "allow" } }); ok(d.status === 302 && new URL(d.loc).searchParams.get("state") === pr.state && !!codeOf(d.loc), "Allow then completes with the original state");
  const e = await hit("/oauth/continue", { jar, ip }); ok(e.status === 400, "the request is single use: continuing again shows an expired error");
}
// ================= 7. PKCE =================
{
  const ip = newIp();
  const f = await flow(alice.jar(), {}, ip), bad = await exchange(f, { code_verifier: rand(48) }, { ip }); ok(bad.status === 400 && bad.json.error === "invalid_grant", "a wrong code_verifier is refused");
  const again = await exchange(f, {}, { ip }); ok(again.status === 400 && again.json.error === "invalid_grant", "...and that code is burnt, even for the right verifier");
  const noCh = await hit("/oauth/authorize?" + params({ code_challenge: undefined, code_challenge_method: undefined }).q, { jar: alice.jar(), ip }); ok(noCh.status === 302 && new URL(noCh.loc).searchParams.get("error") === "invalid_request" && noCh.loc.startsWith(R1), "authorize without a code_challenge is an invalid_request");
  const plainM = await hit("/oauth/authorize?" + params({ code_challenge_method: "plain" }).q, { jar: alice.jar(), ip }); ok(new URL(plainM.loc).searchParams.get("error") === "invalid_request", "code_challenge_method=plain is refused");
  const shortCh = await hit("/oauth/authorize?" + params({ code_challenge: "abc" }).q, { jar: alice.jar(), ip }); ok(new URL(shortCh.loc).searchParams.get("error") === "invalid_request", "a too-short challenge is refused");
  const f2 = await flow(alice.jar(), {}, ip), nov = await exchange(f2, { code_verifier: "short" }, { ip }); ok(nov.status === 400 && nov.json.error === "invalid_request", "a malformed verifier is refused");
  const f3 = await flow(alice.jar(), {}, ip), nov2 = await tokenReq({ code: codeOf(f3.final.loc), redirect_uri: R1 }, { ip }); ok(nov2.status === 400 && nov2.json.error === "invalid_request", "a missing verifier is refused");
}
// ================= 8. codes: single use, replay revokes, expiry, bindings =================
{
  const ip = newIp();
  const f = await flow(alice.jar(), {}, ip), t1 = await exchange(f, {}, { ip }); ok(t1.status === 200, "first exchange works");
  const t2 = await exchange(f, {}, { ip }); ok(t2.status === 400 && t2.json.error === "invalid_grant", "a code can't be used a second time");
  const ui = await hit("/oauth/userinfo", { headers: { Authorization: "Bearer " + t1.json.access_token }, ip }); ok(ui.status === 401 && ui.json.error === "invalid_token", "replaying a code revokes the access token it produced");
  const g = await flow(alice.jar(), {}, ip); await sql("update oauth_codes set expires_at = now() - interval '1 second' where code_hash = $1", [sha(codeOf(g.final.loc))]);
  const te = await exchange(g, {}, { ip }); ok(te.status === 400 && te.json.error === "invalid_grant", "a code older than 60 seconds is refused");
  const ttl = await flow(alice.jar(), {}, ip); const row = (await sql("select extract(epoch from (expires_at - now())) as s from oauth_codes where code_hash = $1", [sha(codeOf(ttl.final.loc))])).rows[0]; ok(row.s > 50 && row.s <= 60, "a fresh code lives about 60 seconds");
  const h = await flow(alice.jar(), {}, ip), tw = await exchange(h, { redirect_uri: R2 }, { ip }); ok(tw.status === 400 && tw.json.error === "invalid_grant", "exchanging with a different redirect_uri than the one authorized is refused");
  const k = await flow(alice.jar(), {}, ip), tg = await exchange(k, { grant_type: "password" }, { ip }); ok(tg.status === 400 && tg.json.error === "unsupported_grant_type", "other grant types are refused");
  const st = await sql("select code_hash from oauth_codes where code_hash = $1", [sha(codeOf(k.final.loc))]); ok(st.rowCount === 1 && !(await sql("select 1 from oauth_codes where code_hash = $1", [codeOf(k.final.loc)])).rowCount, "codes are stored only as hashes");
  const l = await flow(alice.jar(), {}, ip); await sql("insert into oauth_clients(client_id, name, redirect_uris, secret_hash) values('oat-other','Other',$1,$2) on conflict (client_id) do update set secret_hash = excluded.secret_hash", [[R1], sha("oat-secret")]);
  const tc = await tokenReq({ code: codeOf(l.final.loc), redirect_uri: R1, code_verifier: l.verifier }, { ip, id: "oat-other", sec: "oat-secret" }); ok(tc.status === 400 && tc.json.error === "invalid_grant", "a code issued to one client can't be redeemed by another");
}
// ================= 9. redirect_uri and client validation =================
{
  const ip = newIp(), bads = [R1 + "/", R1 + "?x=1", R1.replace("https://", "http://"), R1.replace("/auth/neon/callback", "/auth/other"), "https://CLASH-OF-STRUDELS.freestudyresources.org/auth/neon/callback", "https://evil.example/auth/neon/callback", "https://clash-of-strudels.freestudyresources.org.evil.example/auth/neon/callback", "http://localhost:5174/auth/neon/callback", R2 + "#x", "javascript:alert(1)", "", "//evil.example"];
  const res = await Promise.all(bads.map((u) => hit("/oauth/authorize?" + params({ redirect_uri: u }).q, { jar: alice.jar(), ip })));
  ok(res.every((r) => r.status === 400 && !r.loc && /text\/html/.test(r.headers.get("content-type"))), `${bads.length} unregistered or near-miss redirect URIs get an error page and NO redirect`);
  const unk = await hit("/oauth/authorize?" + params({ client_id: "nope" }).q, { jar: alice.jar(), ip }); ok(unk.status === 400 && !unk.loc, "an unknown client gets an error page and no redirect");
  const none = await hit("/oauth/authorize?" + params({ client_id: undefined }).q, { jar: alice.jar(), ip }); ok(none.status === 400 && !none.loc, "a missing client_id gets an error page and no redirect");
  const good2 = await hit("/oauth/authorize?" + params({ redirect_uri: R2 }).q, { jar: alice.jar(), ip }); ok(good2.status === 302 && good2.loc === "/oauth/continue", "the registered localhost callback is accepted");
  await sql("update oauth_clients set disabled = true where client_id = 'oat-other'"); const dis = await hit("/oauth/authorize?" + params({ client_id: "oat-other", redirect_uri: R1 }).q, { jar: alice.jar(), ip }); ok(dis.status === 400 && !dis.loc, "a disabled client gets an error page and no redirect");
  ok(!/<script/i.test(unk.text) && !unk.text.includes("evil.example"), "the error page never echoes the attacker's address");
  const xss = await hit("/oauth/authorize?" + params({ client_id: "<script>alert(1)</script>" }).q, { ip }); ok(!xss.text.includes("<script>alert"), "a script in client_id is not reflected");
}
// ================= 10. state, scopes, response_type =================
{
  const ip = newIp(), jar = alice.jar();
  const ns = await hit("/oauth/authorize?" + params({ state: undefined }).q, { jar, ip }); ok(ns.status === 302 && ns.loc.startsWith(R1) && new URL(ns.loc).searchParams.get("error") === "invalid_request", "a missing state is an invalid_request");
  const rt = params({ response_type: "token" }), r1 = await hit("/oauth/authorize?" + rt.q, { jar, ip }); ok(new URL(r1.loc).searchParams.get("error") === "unsupported_response_type" && new URL(r1.loc).searchParams.get("state") === rt.state, "response_type=token is refused and the state comes back");
  const sc1 = await hit("/oauth/authorize?" + params({ scope: "openid email" }).q, { jar, ip }); ok(new URL(sc1.loc).searchParams.get("error") === "invalid_scope", "clash-of-strudels can't ask for the email scope");
  const sc2 = await hit("/oauth/authorize?" + params({ scope: "profile" }).q, { jar, ip }); ok(new URL(sc2.loc).searchParams.get("error") === "invalid_scope", "a request without openid is refused");
  const sc3 = await hit("/oauth/authorize?" + params({ scope: "openid admin" }).q, { jar, ip }); ok(new URL(sc3.loc).searchParams.get("error") === "invalid_scope", "unknown scopes are refused");
  const nn = await hit("/oauth/authorize?" + params({ nonce: "x".repeat(300) }).q, { jar, ip }); ok(new URL(nn.loc).searchParams.get("error") === "invalid_request", "an over-long nonce is refused");
  ok(!!new URL(ns.loc).searchParams.get("iss"), "error redirects carry the issuer too");
}
// ================= 11. ID token checks the game must make =================
{
  const t = happy.t.json.id_token, [h, p, s] = t.split(".");
  const tampered = h + "." + Buffer.from(JSON.stringify({ ...JSON.parse(b64d(p)), sub: "00000000-0000-0000-0000-000000000000" })).toString("base64url") + "." + s;
  ok(throws(() => verifyIdToken(tampered)), "a token with a changed payload fails signature verification");
  ok(throws(() => verifyIdToken(t, { now: Date.now() / 1000 + 700 })), "an expired token is rejected");
  ok(throws(() => verifyIdToken(t, { aud: "someone-else" })), "a token for another audience is rejected");
  ok(throws(() => verifyIdToken(t, { iss: "https://evil.example" })), "a token from another issuer is rejected");
  ok(throws(() => verifyIdToken(t, { nonce: "different" })), "a wrong nonce is rejected");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url") + "." + p + ".";
  ok(throws(() => verifyIdToken(none)), "an unsigned (alg none) token is rejected");
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }), fakeInput = h + "." + p, fake = fakeInput + "." + crypto.sign("sha256", Buffer.from(fakeInput), other.privateKey).toString("base64url");
  ok(throws(() => verifyIdToken(fake)), "a token signed by a different key but the same kid is rejected");
}
// ================= 12. consent CSRF and origin =================
{
  const ip = newIp(), jar = alice.jar(); await sql("delete from oauth_consents where user_id = $1", [alice.id]);
  const pr = params(), a = await hit("/oauth/authorize?" + pr.q, { jar, ip }); const c = await hit("/oauth/continue", { jar, ip }), csrf = csrfOf(c.text);
  const n = await hit("/oauth/decision", { method: "POST", jar, ip, form: { decision: "allow" } }); ok(n.status === 403 && !n.loc, "Allow without a CSRF token is refused and issues nothing");
  const w = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf: "0".repeat(64), decision: "allow" } }); ok(w.status === 403 && !w.loc, "Allow with a wrong CSRF token is refused");
  const o = await hit("/oauth/decision", { method: "POST", jar, ip, headers: { Origin: "https://evil.example" }, form: { csrf, decision: "allow" } }); ok(o.status === 403 && !o.loc, "Allow from another origin is refused even with a valid token");
  const j = await hit("/oauth/decision", { method: "POST", jar, ip, body: { csrf, decision: "allow" } }); ok(j.status === 403 || j.status === 400, "a JSON body can't be used to submit the decision");
  const other = await mkUser("mallory", { email: "oat.m@example.com" }); const mj = { ...other.jar(), neon_oauth: jar.neon_oauth };
  const x = await hit("/oauth/decision", { method: "POST", jar: mj, ip, form: { csrf, decision: "allow" } }); ok(x.status === 403 && !x.loc, "a token from one session can't be used in another (even with the same pending request cookie)");
  ok(!(await sql("select 1 from oauth_codes where client_id = 'clash-of-strudels' and user_id = $1 and expires_at > now() and used_at is null and code_challenge = $2", [alice.id, pr.d.code_challenge])).rowCount, "none of those attempts created a code");
  const get = await hit("/oauth/decision", { jar, ip }); ok(get.status === 404, "the decision can't be made with a GET");
  const dn = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf, decision: "deny" } }); ok(dn.status === 302 && new URL(dn.loc).searchParams.get("error") === "access_denied" && new URL(dn.loc).searchParams.get("state") === pr.state && !new URL(dn.loc).searchParams.get("code"), "Cancel returns access_denied with the state and no code");
  const again = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf, decision: "allow" } }); ok(again.status === 400 && !again.loc, "after Cancel the request is gone: a late Allow does nothing");
  const pr2 = params(); await hit("/oauth/authorize?" + pr2.q, { jar, ip }); const c2 = await hit("/oauth/continue", { jar, ip }); await sql("update oauth_requests set expires_at = now() - interval '1 second'"); const late = await hit("/oauth/decision", { method: "POST", jar, ip, form: { csrf: csrfOf(c2.text), decision: "allow" } }); ok(late.status === 400 && !late.loc, "an expired pending request can't be approved");
}
// ================= 13. disabled accounts =================
{
  const ip = newIp(), v = await mkUser("victim", { email: "oat.victim@example.com", password: "victim password 1" });
  const f = await flow(v.jar(), {}, ip), t = await exchange(f, {}, { ip }); ok(t.status === 200, "(setup) a token for the account");
  const g = await flow(v.jar(), {}, ip);                                  // a second, unredeemed code
  ok((await hit("/api/dev/accounts/" + dev.id + "/disable", { method: "POST", jar: dev.jar(), body: { disabled: true }, ip })).status === 403, "a dev can't disable their own account");
  ok((await hit("/api/dev/accounts/" + v.id + "/disable", { method: "POST", jar: alice.jar(), body: { disabled: true }, ip })).status === 403, "a normal account can't disable anyone");
  const d = await hit("/api/dev/accounts/" + v.id + "/disable", { method: "POST", jar: dev.jar(), body: { disabled: true }, ip }); ok(d.status === 200 && d.json.disabled === true, "a dev can disable an account");
  ok((await hit("/api/me", { jar: v.jar(), ip })).status === 401, "its existing sessions are gone straight away");
  const lg = await hit("/api/login", { method: "POST", body: { username: v.username, password: "victim password 1" }, ip }); ok(lg.status === 403 && /disabled/i.test(lg.json.error), "it can't sign in with a password");
  const tg = await exchange(g, {}, { ip }); ok(tg.status === 400 && tg.json.error === "invalid_grant", "a code issued before the ban is invalid_grant");
  const ui = await hit("/oauth/userinfo", { headers: { Authorization: "Bearer " + t.json.access_token }, ip }); ok(ui.status === 401 && ui.json.error === "invalid_token", "its existing access token stops working at userinfo");
  const tk = await mkUser("victim2", { email: "oat.victim2@example.com" }); await sql("update users set disabled_at = now() where id = $1", [tk.id]);
  ok((await hit("/api/me", { jar: tk.jar(), ip })).status === 403, "a still-valid session of a disabled account is refused with 403");
  const az = await hit("/oauth/authorize?" + params().q, { jar: tk.jar(), ip }); ok(az.status === 403 && !az.loc, "authorize for a disabled account is refused");
  const e = await hit("/api/dev/accounts/" + v.id + "/disable", { method: "POST", jar: dev.jar(), body: { disabled: false }, ip }); ok(e.status === 200 && e.json.disabled === false, "a dev can enable it again");
  const lg2 = await hit("/api/login", { method: "POST", body: { username: v.username, password: "victim password 1" }, ip }); ok(lg2.status === 200, "it can sign in again");
  const lst = await hit("/api/dev/accounts", { jar: dev.jar(), ip }); ok(lst.json.accounts.find((a) => a.username === "oat_victim").disabled === false && lst.json.accounts.find((a) => a.username === "oat_victim2").disabled === true, "the accounts list shows who is disabled");
}
// ================= 14. deleted accounts =================
{
  const ip = newIp(), v = await mkUser("goner", { email: "oat.goner@example.com" });
  const f = await flow(v.jar(), {}, ip), t = await exchange(f, {}, { ip }), g = await flow(v.jar(), {}, ip);
  const del = await hit("/api/dev/accounts/" + v.id, { method: "DELETE", jar: dev.jar(), body: { confirm: v.username }, ip }); ok(del.status === 200, "(setup) the account is removed from the dev console");
  const tg = await exchange(g, {}, { ip }); ok(tg.status === 400 && tg.json.error === "invalid_grant", "its unredeemed code is invalid_grant");
  const ui = await hit("/oauth/userinfo", { headers: { Authorization: "Bearer " + t.json.access_token }, ip }); ok(ui.status === 401 && ui.json.error === "invalid_token", "userinfo says invalid_token for a deleted account");
  ok((await sql("select count(*)::int as n from oauth_tokens where user_id = $1", [v.id])).rows[0].n === 0 && (await sql("select count(*)::int as n from oauth_consents where user_id = $1", [v.id])).rows[0].n === 0, "its tokens and consents are deleted with it");
}
// ================= 15. scopes and the email claim =================
{
  const ip = newIp(); await sql("insert into oauth_clients(client_id, name, redirect_uris, allowed_scopes, secret_hash) values('oat-mail','Mail app',$1,'{openid,profile,email}',$2) on conflict (client_id) do update set secret_hash = excluded.secret_hash, allowed_scopes = excluded.allowed_scopes", [[R1], sha("mail-secret")]);
  const f = await flow(plain.jar(), { client_id: "oat-mail", scope: "openid profile email" }, ip); ok(f.consent === true && f.c.text.includes("Your email address"), "the consent page lists the email permission when it's requested");
  const t = await tokenReq({ code: codeOf(f.final.loc), redirect_uri: R1, code_verifier: f.verifier }, { ip, id: "oat-mail", sec: "mail-secret" }), c = JSON.parse(b64d(t.json.id_token.split(".")[1]));
  ok(c.email === "oat.plain@example.com" && c.email_verified === true && c.preferred_username === "oat_plain" && c.aud === "oat-mail", "with the email scope the ID token carries email and email_verified");
  const ui = await hit("/oauth/userinfo", { headers: { Authorization: "Bearer " + t.json.access_token }, ip }); ok(ui.json.email === "oat.plain@example.com", "...and so does userinfo");
  const g = await flow(plain.jar(), { client_id: "oat-mail", scope: "openid" }, ip), t2 = await tokenReq({ code: codeOf(g.final.loc), redirect_uri: R1, code_verifier: g.verifier }, { ip, id: "oat-mail", sec: "mail-secret" }), c2 = JSON.parse(b64d(t2.json.id_token.split(".")[1]));
  ok(!("email" in c2) && !("preferred_username" in c2) && Object.keys(c2).sort().join() === ["aud", "auth_time", "exp", "iat", "iss", "nonce", "sub"].join(), "with only openid there is just the sub (no profile, no email)");
  const un = await mkUser("unverified", { email: "oat.unv@example.com", verified: false }), h = await flow(un.jar(), { client_id: "oat-mail", scope: "openid email" }, ip), t3 = await tokenReq({ code: codeOf(h.final.loc), redirect_uri: R1, code_verifier: h.verifier }, { ip, id: "oat-mail", sec: "mail-secret" });
  ok(JSON.parse(b64d(t3.json.id_token.split(".")[1])).email_verified === false, "an unverified email is reported as email_verified=false");
}
// ================= 16. client authentication =================
{
  const ip = newIp(), f = await flow(alice.jar(), {}, ip);
  const basic = await exchange(f, {}, { ip, basic: true }); ok(basic.status === 200, "HTTP Basic client authentication works");
  const g = await flow(alice.jar(), {}, ip), post = await exchange(g, {}, { ip }); ok(post.status === 200, "client_secret_post works");
  const h = await flow(alice.jar(), {}, ip), wrong = await exchange(h, {}, { ip, sec: "nas_wrong" }); ok(wrong.status === 401 && wrong.json.error === "invalid_client", "a wrong secret is invalid_client");
  const none = await hit("/oauth/token", { method: "POST", ip, form: { grant_type: "authorization_code", code: "x", client_id: "clash-of-strudels" } }); ok(none.status === 401 && none.json.error === "invalid_client", "no secret at all is invalid_client");
  const wb = await exchange(h, {}, { ip, basic: true, sec: "nas_wrong" }); ok(wb.status === 401 && /Basic/.test(wb.headers.get("www-authenticate") || ""), "a failed Basic login answers with WWW-Authenticate");
  const retry = await exchange(h, {}, { ip }); ok(retry.status === 200, "a failed client login does not burn the code");
  await sql("insert into oauth_clients(client_id, name, redirect_uris) values('oat-nosecret','No secret',$1) on conflict do nothing", [[R1]]); const ns = await tokenReq({ code: "x", redirect_uri: R1, code_verifier: rand(48) }, { ip, id: "oat-nosecret", sec: "anything" }); ok(ns.status === 401, "a client with no secret set can never get tokens");
}
// ================= 17. rate limits =================
{
  const a = newIp(); let last; for (let i = 0; i < 31; i++) last = await tokenReq({ code: "x", redirect_uri: R1, code_verifier: rand(48) }, { ip: a }); ok(last.status === 429 && last.json.error === "temporarily_unavailable", "the token endpoint answers 429 after 30 requests a minute from one address");
  const b = await tokenReq({ code: "x", redirect_uri: R1, code_verifier: rand(48) }, { ip: newIp() }); ok(b.status !== 429, "...while other addresses are unaffected");
  const c = newIp(); let lc; for (let i = 0; i < 12; i++) lc = await tokenReq({ code: "x", redirect_uri: R1, code_verifier: rand(48) }, { ip: c, sec: "nas_guess" + i }); ok(lc.status === 429, "repeated wrong client secrets are blocked after 10 failures");
  const d = newIp(); let ld; for (let i = 0; i < 61; i++) ld = await hit("/oauth/authorize?" + params().q, { ip: d, jar: {} }); ok(ld.status === 429 && !ld.loc, "authorize answers 429 after 60 requests a minute from one address");
  const e = newIp(); let le; for (let i = 0; i < 121; i++) le = await hit("/oauth/userinfo", { ip: e, headers: { Authorization: "Bearer " + rand(30) } }); ok(le.status === 429, "userinfo answers 429 after 120 requests a minute");
  const f = newIp(); let lf; for (let i = 0; i < 121; i++) lf = await hit("/.well-known/jwks.json", { ip: f }); ok(lf.status === 429, "the JWKS answers 429 after 120 requests a minute");
  const g = await mkUser("spammer", { email: "oat.spam@example.com" }); await sql("delete from oauth_consents where user_id = $1", [g.id]); const ip = newIp(), gj = g.jar(); await hit("/oauth/authorize?" + params().q, { jar: gj, ip }); let lg; for (let i = 0; i < 22; i++) lg = await hit("/oauth/decision", { method: "POST", jar: gj, ip, form: { csrf: "0".repeat(64), decision: "allow" } }); ok(lg.status === 429, "the consent decision answers 429 after 20 attempts a minute");
}
// ================= 18. userinfo =================
{
  const ip = newIp(), f = await flow(alice.jar(), {}, ip), t = await exchange(f, {}, { ip });
  ok((await hit("/oauth/userinfo", { ip })).status === 401, "userinfo without a token is 401");
  ok((await hit("/oauth/userinfo", { ip, headers: { Authorization: "Bearer not-a-real-token-at-all-123" } })).status === 401, "userinfo with a made-up token is 401");
  await sql("update oauth_tokens set expires_at = now() - interval '1 second' where token_hash = $1", [sha(t.json.access_token)]); ok((await hit("/oauth/userinfo", { ip, headers: { Authorization: "Bearer " + t.json.access_token } })).status === 401, "userinfo with an expired token is 401");
  const f2 = await flow(alice.jar(), {}, ip), t2 = await exchange(f2, {}, { ip }); const post = await hit("/oauth/userinfo", { method: "POST", ip, headers: { Authorization: "Bearer " + t2.json.access_token } }); ok(post.status === 200 && post.json.sub === alice.pid, "userinfo also answers POST");
  ok(post.headers.get("cache-control") === "no-store", "userinfo is not cached");
  const row = (await sql("select token_hash from oauth_tokens where token_hash = $1", [sha(t2.json.access_token)])).rows[0]; ok(!!row && !(await sql("select 1 from oauth_tokens where token_hash = $1", [t2.json.access_token])).rowCount, "access tokens are stored only as hashes");
}
// ================= 19. nothing secret ends up in the logs; privacy policy =================
{
  ok(secret && !log.includes(secret) && !log.includes(happy.t.json.access_token) && !log.includes(happy.t.json.id_token) && !log.includes(codeOf(happy.f.final.loc)), "the server log contains no client secret, code, access token or ID token");
  ok(/OIDC: a new client secret was created for clash-of-strudels/.test(log), "the log only records that a secret was created");
  const priv = fs.readFileSync(path.join(ROOT, "legal/privacy.html"), "utf8"), srvSrc = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  ok(/Signing in to other sites with NEON AI/.test(priv) && /Clash of Strudels/.test(priv), "the privacy policy has the line about signing in to other sites");
  ok(/LEGAL_VERSION = "2026-12-0[12]\.1"/.test(srvSrc) && !/"2026-11-24\.2"/.test(srvSrc), "LEGAL_VERSION was bumped");
  const keyRow = (await sql("select private_pem from oauth_keys limit 1")).rows[0]; ok(!jwks.keys.some((k) => JSON.stringify(k).includes("PRIVATE")) && /PRIVATE KEY/.test(keyRow.private_pem), "the private key exists only in the database, never in the JWKS");
  ok(!fs.readdirSync(ROOT).some((f) => /\.pem$|\.key$/.test(f)) && !/BEGIN (RSA )?PRIVATE KEY/.test(srvSrc + fs.readFileSync(path.join(ROOT, "oidc.js"), "utf8")), "no key file or key text is in the repository");
}
// ================= 20. the new client list in the repo registers no secret =================
{
  const src = fs.readFileSync(path.join(ROOT, "oidc.js"), "utf8"); ok(!/nas_[A-Za-z0-9_-]{20,}/.test(src), "no client secret appears in the source");
}

srv.kill(); await cleanup(); await db.end();
console.log(fails ? `${fails} FAILED` : "ALL OAUTH TESTS PASSED"); process.exit(fails ? 1 : 0);
