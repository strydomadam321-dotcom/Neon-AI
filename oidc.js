// "Continue with NEON AI": a small OpenID Connect provider (authorization code flow + PKCE, RS256 ID tokens).
// Mounted from server.js with the helpers that live there. Nothing secret is stored in the repo: the signing key is generated on first
// start and kept in the database, and client secrets are generated on demand from the Developer settings and stored only as a hash.
import crypto from "node:crypto";
import express from "express";

const b64u = (b) => Buffer.from(b).toString("base64url");
const sha256hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const rand = (n = 32) => crypto.randomBytes(n).toString("base64url");
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const CODE_TTL_S = 60, TOKEN_TTL_S = 600, REQUEST_TTL_S = 600, REQ_COOKIE = "neon_oauth";
const SCOPE_TEXT = {
  openid: "A private ID that lets the app recognise your NEON AI account",
  profile: "Your username and profile picture",
  email: "Your email address and whether it is verified",
};
const ALL_SCOPES = Object.keys(SCOPE_TEXT);

// The registered clients. Redirect URIs must match exactly. Extra production callbacks can be added with the CLASH_REDIRECT_URIS environment variable
// (comma separated, https only). Client secrets are never kept here.
const CLIENTS = () => [{
  client_id: "clash-of-strudels", name: "Clash of Strudels", allowed_scopes: ["openid", "profile"],
  redirect_uris: [
    "https://clash-of-strudels.freestudyresources.org/auth/neon/callback",
    "http://localhost:5173/auth/neon/callback",
    ...String(process.env.CLASH_REDIRECT_URIS || "").split(",").map((x) => x.trim()).filter(Boolean),
  ],
}];
const goodRedirect = (u) => { try { const x = new URL(u); if (x.hash) return false; return x.protocol === "https:" || (x.protocol === "http:" && (x.hostname === "localhost" || x.hostname === "127.0.0.1")); } catch { return false; } };

export async function mountOidc({ app, q, limited, wrap, sha, getCookie, requireAuth, devOnly, isDevRow, escHtml, issuer }) {
  issuer = String(issuer).replace(/\/+$/, "");
  const issuerHost = new URL(issuer).host.toLowerCase();

  // ---------- schema ----------
  await q(`
    alter table users add column if not exists public_id uuid;
    update users set public_id = gen_random_uuid() where public_id is null;
    alter table users alter column public_id set default gen_random_uuid();
    alter table users alter column public_id set not null;
    create unique index if not exists users_public_id_uq on users(public_id);
    alter table users add column if not exists disabled_at timestamptz;
    create table if not exists oauth_clients(
      client_id text primary key, name text not null, redirect_uris text[] not null,
      allowed_scopes text[] not null default '{openid,profile}', secret_hash text,
      disabled boolean not null default false, created_at timestamptz not null default now()
    );
    create table if not exists oauth_keys(
      kid text primary key, alg text not null default 'RS256', private_pem text not null, public_jwk jsonb not null,
      created_at timestamptz not null default now(), retired_at timestamptz
    );
    create table if not exists oauth_requests(id text primary key, params jsonb not null, expires_at timestamptz not null);
    create table if not exists oauth_codes(
      code_hash text primary key, client_id text not null, user_id int not null references users(id) on delete cascade,
      redirect_uri text not null, scope text not null, nonce text, code_challenge text not null, auth_time bigint not null,
      expires_at timestamptz not null, used_at timestamptz
    );
    create table if not exists oauth_tokens(
      token_hash text primary key, code_hash text, client_id text not null, user_id int not null references users(id) on delete cascade,
      scope text not null, expires_at timestamptz not null
    );
    create index if not exists oauth_tokens_code on oauth_tokens(code_hash);
    create table if not exists oauth_consents(
      user_id int not null references users(id) on delete cascade, client_id text not null, scope text not null,
      at timestamptz not null default now(), primary key(user_id, client_id)
    );
  `);
  for (const c of CLIENTS()) {
    const uris = [...new Set(c.redirect_uris.filter(goodRedirect))];
    await q(`insert into oauth_clients(client_id, name, redirect_uris, allowed_scopes) values($1,$2,$3,$4)
             on conflict (client_id) do update set name = $2, redirect_uris = $3, allowed_scopes = $4`, [c.client_id, c.name, uris, c.allowed_scopes]);
  }

  // ---------- signing key (RS256), generated once and kept in the database ----------
  const sealKey = process.env.OIDC_KEY_SECRET ? crypto.createHash("sha256").update("oidc-key:" + process.env.OIDC_KEY_SECRET).digest() : null;   // optional extra encryption at rest
  const seal = (pem) => { if (!sealKey) return pem; const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", sealKey, iv); const e = Buffer.concat([c.update(pem, "utf8"), c.final()]); return "enc:" + Buffer.concat([iv, c.getAuthTag(), e]).toString("base64"); };
  const unseal = (v) => { if (!String(v).startsWith("enc:")) return v; if (!sealKey) throw new Error("OIDC_KEY_SECRET is needed to read the signing key"); const b = Buffer.from(v.slice(4), "base64"), d = crypto.createDecipheriv("aes-256-gcm", sealKey, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"); };
  let signer = null;
  async function loadKey() {
    const row = (await q("select * from oauth_keys where retired_at is null order by created_at desc limit 1")).rows[0];
    if (row) { signer = { kid: row.kid, key: crypto.createPrivateKey(unseal(row.private_pem)) }; return; }
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" }), kid = sha256hex(jwk.n).slice(0, 16);
    await q("insert into oauth_keys(kid, alg, private_pem, public_jwk) values($1,'RS256',$2,$3)", [kid, seal(privateKey.export({ type: "pkcs8", format: "pem" })), { ...jwk, kid, use: "sig", alg: "RS256" }]);
    signer = { kid, key: privateKey };
    console.log("OIDC: generated a new signing key", kid);
  }
  await loadKey();
  const signJwt = (claims) => {
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: signer.kid })), body = b64u(JSON.stringify(claims)), input = head + "." + body;
    return input + "." + b64u(crypto.sign("sha256", Buffer.from(input), signer.key));
  };

  // ---------- small helpers ----------
  const noStore = (res) => res.set({ "Cache-Control": "no-store", Pragma: "no-cache" });
  const page = (res, status, title, body) => {
    noStore(res);
    res.status(status).set({ "Content-Security-Policy": "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", "Referrer-Policy": "same-origin" }).type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:radial-gradient(1200px 600px at 50% -10%,#3a1370,#0b0220 60%);color:#f1e9ff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.card{width:min(440px,100%);padding:28px 26px;border-radius:20px;background:rgba(24,8,60,.82);border:1px solid rgba(255,255,255,.14);box-shadow:0 20px 60px rgba(0,0,0,.5),0 0 40px rgba(255,95,216,.15)}
.brand{font-weight:800;letter-spacing:.3em;font-size:13px;color:#ff5fd8;margin-bottom:14px}h1{margin:0 0 6px;font-size:22px}p{line-height:1.55;color:#cdbfee;margin:8px 0}
.who{display:flex;align-items:center;gap:12px;margin:16px 0;padding:12px;border-radius:14px;background:rgba(255,255,255,.06)}.av{width:42px;height:42px;border-radius:50%;object-fit:cover;display:grid;place-items:center;font-weight:800;color:#0b0220;background:linear-gradient(135deg,#5ee7ff,#ff5fd8)}
ul{margin:12px 0;padding:0;list-style:none}li{padding:9px 0 9px 28px;position:relative;border-bottom:1px solid rgba(255,255,255,.08);font-size:14.5px}li:before{content:"✓";position:absolute;left:4px;color:#5dff9b;font-weight:800}
.row{display:flex;gap:10px;margin-top:20px}button{flex:1;height:44px;border-radius:12px;font:inherit;font-weight:700;cursor:pointer;border:1px solid rgba(255,255,255,.25);color:#fff;background:transparent}
button.go{border:0;background:linear-gradient(120deg,#ff5fd8,#8b5cf6);box-shadow:0 0 18px rgba(255,95,216,.35)}small{display:block;margin-top:14px;color:#9d8cc4;line-height:1.5}
</style></head><body><main class="card"><div class="brand">NEON AI</div>${body}</main></body></html>`);
  };
  const errorPage = (res, msg, status = 400) => page(res, status, "Can't continue", `<h1>We can't continue</h1><p>${escHtml(msg)}</p><small>Go back to the app you came from and try again.</small>`);
  // errors after the redirect URI is known to be valid travel back to the app in the URL, as the standard says
  const redirectBack = (res, uri, params) => { const u = new URL(uri); for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, String(v)); noStore(res); res.set("Referrer-Policy", "no-referrer").redirect(302, u.toString()); };
  const jsonErr = (res, status, error, desc, extra = {}) => { noStore(res); return res.status(status).set(extra).json({ error, ...(desc ? { error_description: desc } : {}) }); };
  const str = (v, max = 2048) => (typeof v === "string" ? v.slice(0, max) : "");

  // only the canonical host answers (the Render address and any other hostname get a plain 404), so the issuer is one place
  const paths = ["/oauth", "/.well-known/openid-configuration", "/.well-known/jwks.json"];
  app.use(paths, (req, res, next) => (String(req.get("host") || "").toLowerCase() === issuerHost ? next() : res.status(404).type("text").send("Not found")));
  const urlencoded = express.urlencoded({ extended: false, limit: "20kb" }), json = express.json({ limit: "20kb" });

  // the signed-in user for this browser (the normal NEON AI session cookie)
  async function sessionUser(req) {
    const t = getCookie(req, "neon_sid"); if (!t) return null;
    return (await q(`select u.id, u.username, u.avatar, u.public_id, u.email, u.email_verified, u.disabled_at, s.token_hash, s.created_at as session_at
                     from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`, [sha(t)])).rows[0] || null;
  }
  const claimsFor = (u, scope) => {
    const s = new Set(String(scope).split(" ")), c = { sub: u.public_id };
    if (s.has("profile")) { c.preferred_username = u.username; if (u.avatar) c.picture = u.avatar; }
    if (s.has("email") && u.email) { c.email = u.email; c.email_verified = !!u.email_verified; }
    return c;
  };
  const setReqCookie = (req, res, rid) => res.cookie(REQ_COOKIE, rid, { httpOnly: true, sameSite: "lax", secure: req.secure, path: "/", maxAge: REQUEST_TTL_S * 1000 });
  const csrfFor = (u, rid) => sha256hex("oauth-csrf:" + u.token_hash + ":" + rid);

  // ---------- discovery and keys (public) ----------
  const publicCache = (res) => res.set({ "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" });
  app.get("/.well-known/openid-configuration", (req, res) => {
    if (limited("oidcdisc:" + req.ip, 120, 60e3)) return jsonErr(res, 429, "temporarily_unavailable");
    publicCache(res).json({
      issuer, authorization_endpoint: issuer + "/oauth/authorize", token_endpoint: issuer + "/oauth/token", userinfo_endpoint: issuer + "/oauth/userinfo", jwks_uri: issuer + "/.well-known/jwks.json",
      response_types_supported: ["code"], grant_types_supported: ["authorization_code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ALL_SCOPES, token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"], code_challenge_methods_supported: ["S256"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "preferred_username", "picture", "email", "email_verified"], authorization_response_iss_parameter_supported: true,
    });
  });
  app.get("/.well-known/jwks.json", wrap(async (req, res) => {
    if (limited("oidcjwks:" + req.ip, 120, 60e3)) return jsonErr(res, 429, "temporarily_unavailable");
    const rows = (await q("select public_jwk from oauth_keys where retired_at is null or retired_at > now() - interval '7 days' order by created_at desc")).rows;
    publicCache(res).json({ keys: rows.map((r) => r.public_jwk) });
  }));

  // ---------- authorize ----------
  app.get("/oauth/authorize", wrap(async (req, res) => {
    if (limited("oauthz:" + req.ip, 60, 60e3)) return errorPage(res, "Too many requests. Wait a minute and try again.", 429);
    const p = Object.fromEntries(["client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method", "prompt"].map((k) => [k, str(req.query[k], 1024)]));
    const client = p.client_id ? (await q("select * from oauth_clients where client_id = $1 and not disabled", [p.client_id])).rows[0] : null;
    // an unknown app or an unregistered address NEVER gets a redirect: it would be an open redirect
    if (!client) return errorPage(res, "This app isn't registered with NEON AI.");
    if (!p.redirect_uri || !client.redirect_uris.includes(p.redirect_uri)) return errorPage(res, "This app asked to send you to an address it hasn't registered, so we stopped.");
    const fail = (error, desc) => redirectBack(res, p.redirect_uri, { error, error_description: desc, state: p.state, iss: issuer });
    if (p.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
    if (!p.state) return fail("invalid_request", "state is required.");
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge) || p.code_challenge_method !== "S256") return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
    const scopes = [...new Set(p.scope.split(/\s+/).filter(Boolean))];
    if (!scopes.includes("openid")) return fail("invalid_scope", "The openid scope is required.");
    if (scopes.some((s) => !client.allowed_scopes.includes(s))) return fail("invalid_scope", "That scope isn't available to this app.");
    if (p.nonce.length > 256) return fail("invalid_request", "nonce is too long.");
    const u = await sessionUser(req);
    if (u && u.disabled_at) return errorPage(res, "This NEON AI account has been disabled.", 403);
    if (p.prompt === "none" && !u) return fail("login_required", "The user isn't signed in.");
    const rid = rand(24);
    await q("insert into oauth_requests(id, params, expires_at) values($1,$2,$3)", [rid, { ...p, scope: scopes.join(" ") }, new Date(Date.now() + REQUEST_TTL_S * 1000)]);
    setReqCookie(req, res, rid); noStore(res);
    res.redirect(302, u ? "/oauth/continue" : "/?oauth=1");          // signed out: the normal sign-in screen, which then comes back to /oauth/continue
  }));

  async function loadRequest(req) {
    const rid = getCookie(req, REQ_COOKIE); if (!rid) return null;
    const r = (await q("select * from oauth_requests where id = $1 and expires_at > now()", [rid])).rows[0];
    return r ? { rid, p: r.params } : null;
  }
  async function issueCode(req, res, u, rq) {
    const p = rq.p, code = rand(32);
    await q("insert into oauth_codes(code_hash, client_id, user_id, redirect_uri, scope, nonce, code_challenge, auth_time, expires_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [sha256hex(code), p.client_id, u.id, p.redirect_uri, p.scope, p.nonce || null, p.code_challenge, Math.floor(new Date(u.session_at).getTime() / 1000), new Date(Date.now() + CODE_TTL_S * 1000)]);
    await q("delete from oauth_requests where id = $1", [rq.rid]);
    res.clearCookie(REQ_COOKIE, { path: "/" });
    redirectBack(res, p.redirect_uri, { code, state: p.state, iss: issuer });
  }
  // after sign-in (or straight away when already signed in): consent, unless this exact access was already allowed
  app.get("/oauth/continue", wrap(async (req, res) => {
    noStore(res);
    const rq = await loadRequest(req);
    if (!rq) return errorPage(res, "This sign-in request has expired.");
    const u = await sessionUser(req);
    if (!u) return res.redirect(302, "/?oauth=1");
    if (u.disabled_at) { await q("delete from oauth_requests where id = $1", [rq.rid]); return redirectBack(res, rq.p.redirect_uri, { error: "access_denied", error_description: "This account is disabled.", state: rq.p.state, iss: issuer }); }
    const client = (await q("select name from oauth_clients where client_id = $1 and not disabled", [rq.p.client_id])).rows[0];
    if (!client) return errorPage(res, "This app isn't available any more.");
    const have = (await q("select scope from oauth_consents where user_id = $1 and client_id = $2", [u.id, rq.p.client_id])).rows[0];
    const want = rq.p.scope.split(" ");
    if (have && rq.p.prompt !== "consent" && want.every((s) => have.scope.split(" ").includes(s))) return issueCode(req, res, u, rq);
    const avatar = u.avatar && /^https:\/\//.test(u.avatar) ? `<img class="av" alt="" src="${escHtml(u.avatar)}" referrerpolicy="no-referrer">` : `<div class="av">${escHtml((u.username[0] || "?").toUpperCase())}</div>`;
    page(res, 200, "Continue with NEON AI", `<h1>Continue to ${escHtml(client.name)}?</h1><p><b>${escHtml(client.name)}</b> wants to sign you in with your NEON AI account.</p>
      <div class="who">${avatar}<div><b>${escHtml(u.username)}</b><br><span style="color:#9d8cc4;font-size:13px">Signed in to NEON AI</span></div></div>
      <p>It will be able to see:</p><ul>${want.map((s) => `<li>${escHtml(SCOPE_TEXT[s] || s)}</li>`).join("")}</ul>
      <p>It will <b>not</b> see your password, your chats or your plan.</p>
      <form method="post" action="/oauth/decision"><input type="hidden" name="csrf" value="${csrfFor(u, rq.rid)}"><div class="row"><button name="decision" value="deny" type="submit">Cancel</button><button class="go" name="decision" value="allow" type="submit">Allow</button></div></form>
      <small>You can stop using this any time by not signing in with it again. Not you? Cancel, sign out of NEON AI, and start again.</small>`);
  }));
  app.post("/oauth/decision", urlencoded, wrap(async (req, res) => {
    noStore(res);
    const o = req.get("origin");
    if (o && o !== "null") { try { if (new URL(o).host.toLowerCase() !== issuerHost) return errorPage(res, "That request came from another site, so we stopped.", 403); } catch { return errorPage(res, "Bad request.", 403); } }
    const rq = await loadRequest(req);
    if (!rq) return errorPage(res, "This sign-in request has expired.");
    const u = await sessionUser(req);
    if (!u || u.disabled_at) return errorPage(res, "You're not signed in to NEON AI any more.", 403);
    if (limited("oauthdec:" + u.id, 20, 60e3)) return errorPage(res, "Too many attempts. Wait a minute.", 429);
    if (!safeEq(str(req.body?.csrf, 100), csrfFor(u, rq.rid))) return errorPage(res, "This page expired or wasn't made by NEON AI, so nothing was shared. Go back and try again.", 403);
    if (req.body?.decision === "deny") {
      await q("delete from oauth_requests where id = $1", [rq.rid]); res.clearCookie(REQ_COOKIE, { path: "/" });
      return redirectBack(res, rq.p.redirect_uri, { error: "access_denied", error_description: "The user said no.", state: rq.p.state, iss: issuer });
    }
    if (req.body?.decision !== "allow") return errorPage(res, "Bad request.", 400);
    await q(`insert into oauth_consents(user_id, client_id, scope, at) values($1,$2,$3,now()) on conflict (user_id, client_id) do update set scope = $3, at = now()`, [u.id, rq.p.client_id, rq.p.scope]);
    return issueCode(req, res, u, rq);
  }));

  // ---------- token ----------
  function clientCreds(req) {
    const h = req.get("authorization") || "";
    if (/^basic /i.test(h)) { try { const [id, ...rest] = Buffer.from(h.slice(6), "base64").toString("utf8").split(":"); return { id: decodeURIComponent(id), secret: decodeURIComponent(rest.join(":")), basic: true }; } catch { return { id: "", secret: "", basic: true }; } }
    return { id: str(req.body?.client_id, 200), secret: str(req.body?.client_secret, 500), basic: false };
  }
  app.post("/oauth/token", urlencoded, json, wrap(async (req, res) => {
    if (limited("oauthtok:" + req.ip, 30, 60e3)) return jsonErr(res, 429, "temporarily_unavailable", "Too many requests.");
    const cr = clientCreds(req);
    const client = cr.id ? (await q("select * from oauth_clients where client_id = $1 and not disabled", [cr.id])).rows[0] : null;
    if (!client || !client.secret_hash || !cr.secret || !safeEq(sha256hex(cr.secret), client.secret_hash)) {
      if (limited("oauthfail:" + req.ip + ":" + cr.id, 10, 15 * 60e3)) return jsonErr(res, 429, "temporarily_unavailable", "Too many failed attempts.");
      return jsonErr(res, 401, "invalid_client", "Client authentication failed.", cr.basic ? { "WWW-Authenticate": 'Basic realm="oauth"' } : {});
    }
    const b = req.body || {};
    if (b.grant_type !== "authorization_code") return jsonErr(res, 400, "unsupported_grant_type", "Only authorization_code is supported.");
    const code = str(b.code, 200), verifier = str(b.code_verifier, 200), redirect = str(b.redirect_uri, 1024);
    if (!code || !redirect || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return jsonErr(res, 400, "invalid_request", "code, redirect_uri and a valid code_verifier are required.");
    const codeHash = sha256hex(code);
    const row = (await q("update oauth_codes set used_at = now() where code_hash = $1 and used_at is null and expires_at > now() returning *", [codeHash])).rows[0];
    if (!row) {
      const old = (await q("select used_at from oauth_codes where code_hash = $1", [codeHash])).rows[0];
      if (old && old.used_at) await q("delete from oauth_tokens where code_hash = $1", [codeHash]);       // a code used twice: whatever it produced is revoked
      return jsonErr(res, 400, "invalid_grant", "That code is invalid, expired or already used.");
    }
    if (row.client_id !== client.client_id || row.redirect_uri !== redirect) return jsonErr(res, 400, "invalid_grant", "That code was issued to a different client or address.");
    if (!safeEq(b64u(crypto.createHash("sha256").update(verifier).digest()), row.code_challenge)) return jsonErr(res, 400, "invalid_grant", "PKCE verification failed.");
    const user = (await q("select id, username, avatar, public_id, email, email_verified, disabled_at from users where id = $1", [row.user_id])).rows[0];
    if (!user || user.disabled_at) return jsonErr(res, 400, "invalid_grant", "This account isn't available.");
    const now = Math.floor(Date.now() / 1000), access = rand(32);
    await q("insert into oauth_tokens(token_hash, code_hash, client_id, user_id, scope, expires_at) values($1,$2,$3,$4,$5,$6)", [sha256hex(access), codeHash, client.client_id, user.id, row.scope, new Date((now + TOKEN_TTL_S) * 1000)]);
    const idToken = signJwt({ iss: issuer, sub: user.public_id, aud: client.client_id, iat: now, exp: now + TOKEN_TTL_S, auth_time: Number(row.auth_time), ...(row.nonce ? { nonce: row.nonce } : {}), ...claimsFor(user, row.scope) });
    noStore(res).json({ access_token: access, token_type: "Bearer", expires_in: TOKEN_TTL_S, scope: row.scope, id_token: idToken });
  }));

  // ---------- userinfo ----------
  const userinfo = wrap(async (req, res) => {
    if (limited("oauthui:" + req.ip, 120, 60e3)) return jsonErr(res, 429, "temporarily_unavailable");
    const m = /^bearer (\S{20,200})$/i.exec(req.get("authorization") || "");
    const bad = () => jsonErr(res, 401, "invalid_token", "The access token is invalid, expired, or the account is gone.", { "WWW-Authenticate": 'Bearer error="invalid_token"' });
    if (!m) return bad();
    const t = (await q(`select t.scope, u.id, u.username, u.avatar, u.public_id, u.email, u.email_verified, u.disabled_at from oauth_tokens t join users u on u.id = t.user_id
                        where t.token_hash = $1 and t.expires_at > now()`, [sha256hex(m[1])])).rows[0];
    if (!t || t.disabled_at) return bad();
    noStore(res).json(claimsFor(t, t.scope));
  });
  app.get("/oauth/userinfo", userinfo); app.post("/oauth/userinfo", userinfo);

  // ---------- developer tools: client secrets (shown once) and disabling accounts ----------
  app.get("/api/dev/oauth/clients", requireAuth, wrap(async (req, res) => {
    if (devOnly(req, res)) return;
    const rows = (await q("select client_id, name, redirect_uris, allowed_scopes, secret_hash is not null as has_secret, disabled from oauth_clients order by created_at")).rows;
    noStore(res).json({ issuer, clients: rows.map((r) => ({ id: r.client_id, name: r.name, redirectUris: r.redirect_uris, scopes: r.allowed_scopes, hasSecret: r.has_secret, disabled: r.disabled })) });
  }));
  app.post("/api/dev/oauth/clients/:id/secret", requireAuth, wrap(async (req, res) => {
    if (devOnly(req, res)) return;
    if (limited("oauthsecret:" + req.user.id, 10, 3600e3)) return res.status(429).json({ error: "Too many new secrets this hour." });
    const secret = "nas_" + rand(32);
    const r = await q("update oauth_clients set secret_hash = $2 where client_id = $1", [String(req.params.id), sha256hex(secret)]);
    if (!r.rowCount) return res.status(404).json({ error: "Unknown client." });
    console.log(`OIDC: a new client secret was created for ${req.params.id} by ${req.user.username}`);        // the secret itself is never logged
    noStore(res).json({ secret });
  }));
  app.post("/api/dev/accounts/:id/disable", requireAuth, express.json({ limit: "2kb" }), wrap(async (req, res) => {
    if (devOnly(req, res)) return;
    const id = Number(req.params.id) || 0, on = req.body?.disabled !== false;
    const u = (await q("select id, username, email_norm, email_verified from users where id = $1", [id])).rows[0];
    if (!u) return res.status(404).json({ error: "That account doesn't exist any more." });
    if (u.id === req.user.id) return res.status(403).json({ error: "You can't disable your own account." });
    if (isDevRow(u)) return res.status(403).json({ error: "Developer accounts can't be disabled here." });
    await q("update users set disabled_at = $2 where id = $1", [u.id, on ? new Date() : null]);
    if (on) { await q("delete from sessions where user_id = $1", [u.id]); await q("delete from oauth_tokens where user_id = $1", [u.id]); }
    console.log(`Account ${u.username} (#${u.id}) ${on ? "disabled" : "enabled"} by ${req.user.username}`);
    res.json({ ok: true, disabled: on });
  }));

  setInterval(() => { q("delete from oauth_requests where expires_at < now()").catch(() => {}); q("delete from oauth_codes where expires_at < now() - interval '1 day'").catch(() => {}); q("delete from oauth_tokens where expires_at < now()").catch(() => {}); }, 15 * 60e3).unref();
  return { issuer };
}
