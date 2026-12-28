/*
 * CBudget public server: ONE Cloudflare Worker for everyone who uses the public app. It shares nothing with the
 * private one (worker/): own storage, own bank keys, own payments.
 *   1. Bank logins and payments lists (Enable Banking for Europe, Plaid for the USA) with the app's own keys.
 *   2. Subscriptions (Stripe). Without an active plan there is no bank access and no backup upload.
 *   3. One encrypted backup per user. The phone encrypts it; this server only holds scrambled bytes.
 *
 * Accounts: the phone sends an ID and a secret (random, or worked out from email and password on the phone). Only a
 * hash of the secret is kept. The email is never sent here.
 *
 * Secrets (Cloudflare > this Worker > Settings > Variables and Secrets). Each part works once its secrets are in:
 *   EB_APP_ID, EB_PRIVATE_KEY      Enable Banking application of the public app (.pem, PKCS#8)
 *   PLAID_CLIENT_ID, PLAID_SECRET  Plaid (PLAID_ENV: "production" by default, or "sandbox")
 *   STRIPE_SECRET_KEY              Stripe
 * Settings: ALLOWED_ORIGIN, SIGNUPS ("off" = no new users), CODES ("off" = access codes stop working),
 *   CODE_HASH (another code), CODE_MAX (accounts one code can open, 5), PLAID_MAX_ITEMS (US bank logins, 10)
 * KV binding: STORE
 */
const EB = 'https://api.enablebanking.com';
const MAX_BACKUP_BYTES = 3 * 1024 * 1024;
const COUNTRIES = ['LV', 'LT', 'EE'];
const PRICES = { month: { cents: 100, name: 'CBudget monthly' }, year: { cents: 960, name: 'CBudget yearly' } };
const GRACE = 3 * 864e5; // a renewal that is a little late doesn't cut anyone off
// One-way fingerprint of the access code (same as in public/config.js). The code itself is nowhere.
const CODE_HASH = '87b0fc87465c5c3bb095946b8f1ab9b4b03830c9c37d3bc237cd33cc94d051cc';
const PER_USER = ['backup', 'eb', 'plaid', 'sub', 'pay', 'free'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;
    const cors = {
      'access-control-allow-origin': env.ALLOWED_ORIGIN || '*',
      'access-control-allow-headers': 'content-type, authorization, x-user',
      'access-control-allow-methods': 'POST, GET, OPTIONS', 'vary': 'origin'
    };
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' } });
    const html = (body, status = 200, extra) => new Response(page(body), { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', ...(extra || {}) } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    try {
      if (!env.STORE) throw fail('Storage is not set up: add a KV binding named STORE', 500);
      // ---- pages the bank, Plaid and Stripe send the browser to ----
      if (req.method === 'GET') {
        if (path === '/callback') return await ebCallback(env, url, html);
        if (path === '/plaid/link') return await plaidLinkPage(env, req, url, html);
        if (path === '/paid') return html('<h1>Thank you</h1><p>Go back to CBudget. Your plan is active.</p>');
        if (path === '/unpaid') return html('<h1>Not paid</h1><p>Nothing was charged. Go back to CBudget to try again.</p>');
        if (path === '/') return json({ ok: true, name: 'CBudget', banks: !!(env.EB_APP_ID && env.EB_PRIVATE_KEY), us: !!env.PLAID_CLIENT_ID, payments: !!env.STRIPE_SECRET_KEY });
        return json({ error: 'Not found' }, 404);
      }
      if (req.method !== 'POST') return json({ error: 'Not allowed' }, 405);
      if (path === '/plaid/done') return await plaidDone(env, url, req, json);
      if (path === '/undo') return await undo(env, url, html);

      const uid = await who(req, env);
      if (!uid) return json({ error: 'Not authorised' }, 401);
      const body = (await req.json().catch(() => null)) || {};

      // ---- plan ----
      if (path === '/sub/status') return json(await plan(env, uid));
      if (path === '/sub/checkout') return json(await checkout(env, uid, body, url.origin));
      if (path === '/sub/cancel') return json(await cancel(env, uid));
      if (path === '/sub/code') return json(await useCode(env, uid, body, req));

      // ---- account ----
      if (path === '/backup/get') { const b = await read(env, 'backup', uid); return b ? json(b) : json({ error: 'No backup found' }, 404); }
      if (path === '/backup/info') { const b = await read(env, 'backup', uid); return json(b ? { exists: true, id: b.id, savedAt: b.savedAt } : { exists: false }); }
      if (path === '/account/move') return json(await move(env, uid, body));
      if (path === '/account/delete') return json(await removeAccount(env, uid));
      if (path === '/banks') return json({ banks: await banks(env, body) });

      // ---- everything below needs an active plan ----
      if (!['/backup/put', '/start', '/claim', '/transactions', '/plaid/start', '/plaid/status', '/plaid/transactions'].includes(path)) return json({ error: 'Not found' }, 404);
      if (!(await plan(env, uid)).active) return json({ error: 'Choose a plan first' }, 402);
      if (path === '/backup/put') {
        const blob = typeof body.blob === 'string' ? body.blob : '';
        if (!blob || blob.length > MAX_BACKUP_BYTES) return json({ error: 'Backup missing or too large' }, 400);
        const savedAt = Date.now();
        await write(env, 'backup', uid, { blob, id: String(body.id || '').slice(0, 80), savedAt });
        return json({ ok: true, savedAt });
      }
      if (path === '/start') return json(await ebStart(env, uid, body, url.origin));
      if (path === '/claim') {
        const k = 'claim:' + String(body.state || ''), c = JSON.parse((await env.STORE.get(k)) || 'null');
        if (!c || c.uid !== uid) return json({ status: 'waiting' }, 202);
        await env.STORE.delete(k);
        return json(c.error ? { error: c.error } : c.session);
      }
      if (path === '/transactions') return json({ transactions: await ebTransactions(env, uid, body, req) });
      if (path === '/plaid/start') return json(await plaidStart(env, uid, url.origin));
      if (path === '/plaid/status') {
        const it = await read(env, 'plaid', uid);
        return it ? json({ connected: true, accounts: it.accounts || [], connectedAt: it.connectedAt }) : json({ connected: false }, 202);
      }
      return json({ transactions: await plaidTransactions(env, uid, body) });
    } catch (e) {
      if (!e.status) console.error(path, e && e.message);
      return json({ error: e.status ? e.message : 'Something went wrong. Try again.' }, e.status || 500);
    }
  }
};

// ================= small helpers =================
function fail(msg, status) { const e = new Error(msg); e.status = status || 400; return e; }
const read = async (env, name, uid) => JSON.parse((await env.STORE.get(name + ':' + uid)) || 'null');
const write = (env, name, uid, o) => env.STORE.put(name + ':' + uid, JSON.stringify(o));
const hexOf = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (x) => hexOf(await crypto.subtle.digest('SHA-256', typeof x === 'string' ? new TextEncoder().encode(x) : x));
const rand = () => hexOf(crypto.getRandomValues(new Uint8Array(20)));
/** Counts tries per internet address; false when there were too many. */
async function allow(env, name, req, max, seconds) {
  const k = 'rate:' + name + ':' + (await sha256('ip|' + (req.headers.get('cf-connecting-ip') || 'x'))).slice(0, 24);
  const n = Number(await env.STORE.get(k)) || 0;
  if (n >= max) return false;
  await env.STORE.put(k, String(n + 1), { expirationTtl: seconds });
  return true;
}
async function count(env, name, d) {
  const n = Math.max(0, (Number(await env.STORE.get(name)) || 0) + d);
  if (d) await env.STORE.put(name, String(n));
  return n;
}

// ================= accounts =================
async function who(req, env) {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), uid = req.headers.get('x-user') || '';
  if (!/^[a-z0-9]{20,64}$/.test(uid) || tok.length < 32 || tok.length > 200) return null;
  const h = await sha256(tok), u = await read(env, 'user', uid);
  if (u) return u.h === h ? uid : null;
  if (env.SIGNUPS === 'off') return null;
  if (!(await allow(env, 'signup', req, 30, 86400))) throw fail('Too many new accounts from here. Try again tomorrow.', 429);
  await write(env, 'user', uid, { h, created: Date.now() });
  return uid;
}
async function move(env, uid, body) {
  const nu = String(body.uid || ''), ns = String(body.secret || '');
  if (!/^[a-z0-9]{20,64}$/.test(nu) || ns.length < 32 || ns.length > 200) throw fail('Bad new account');
  if (nu === uid) return { ok: true };
  if (await env.STORE.get('user:' + nu)) throw fail('That account is already in use.', 409);
  await write(env, 'user', nu, { h: await sha256(ns), created: Date.now() });
  for (const name of PER_USER) {
    const v = await env.STORE.get(name + ':' + uid);
    if (v !== null) { await env.STORE.put(name + ':' + nu, v); await env.STORE.delete(name + ':' + uid); }
  }
  await env.STORE.delete('user:' + uid);
  return { ok: true };
}
/** Everything about the user goes: bank access, the running subscription, the backup and the account. */
async function removeAccount(env, uid) {
  const p = await plan(env, uid);
  if (p.active && !p.free && !p.ends) await stripe(env, 'DELETE', '/subscriptions/' + (await read(env, 'sub', uid)).id);
  const e = await read(env, 'eb', uid); if (e && e.session_id) await eb(env, 'DELETE', '/sessions/' + encodeURIComponent(e.session_id)).catch(() => {});
  const it = await read(env, 'plaid', uid);
  if (it) { await plaid(env, '/item/remove', { access_token: it.access_token }).catch(() => {}); await count(env, 'plaid_count', -1); }
  if (await env.STORE.get('free:' + uid)) await count(env, 'free_count', -1);
  for (const name of PER_USER) await env.STORE.delete(name + ':' + uid);
  await env.STORE.delete('user:' + uid);
  return { ok: true };
}

// ================= plan (Stripe) =================
// No webhook needed: what Stripe says is asked when the paid time is over, and once a day.
async function stripe(env, method, path, form) {
  if (!env.STRIPE_SECRET_KEY) throw fail('Payments are not open yet', 503);
  const res = await fetch('https://api.stripe.com/v1' + path, {
    method, headers: { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('stripe', path.split('/')[1], res.status, d.error && d.error.code); throw fail('The payment service did not answer. Try again.', 502); }
  return d;
}
async function plan(env, uid) {
  if (env.CODES !== 'off') { const f = await read(env, 'free', uid); if (f && f.hash === (env.CODE_HASH || CODE_HASH)) return { active: true, free: true }; }
  let s = await read(env, 'sub', uid);
  const now = Date.now();
  if (!s || s.until < now) { // a checkout that was finished since the last look?
    for (const id of (await read(env, 'pay', uid)) || []) {
      const c = await stripe(env, 'GET', '/checkout/sessions/' + encodeURIComponent(id)).catch(() => null);
      if (c && c.status === 'complete' && c.subscription && c.client_reference_id) {
        s = { id: typeof c.subscription === 'string' ? c.subscription : c.subscription.id, customer: c.customer, until: 0, checked: 0 };
        await env.STORE.delete('pay:' + uid);
        break;
      }
    }
  }
  if (!s) return { active: false };
  if (s.until < now || now - s.checked > 864e5) {
    const r = await stripe(env, 'GET', '/subscriptions/' + encodeURIComponent(s.id)).catch(() => null);
    if (r) { s = Object.assign(s, subInfo(r), { checked: now }); await write(env, 'sub', uid, s); }
  }
  return { active: s.until + GRACE > now, until: s.until, plan: s.plan, ends: s.ends };
}
function subInfo(r) {
  const it = ((r.items && r.items.data) || [])[0] || {};
  const end = r.current_period_end || it.current_period_end || 0, start = r.current_period_start || it.current_period_start || 0;
  // a renewal that wasn't paid: only the time before it was paid for
  const until = ['active', 'trialing'].includes(r.status) ? end : r.status === 'past_due' ? start : Math.min(end, r.ended_at || start);
  return { until: until * 1000, plan: it.price && it.price.recurring && it.price.recurring.interval === 'year' ? 'year' : 'month', ends: !!(r.cancel_at_period_end || r.cancel_at || r.ended_at) };
}
async function checkout(env, uid, body, origin) {
  if ((await plan(env, uid)).active) throw fail('Your plan is already active');
  const id = body.plan === 'month' ? 'month' : 'year', p = PRICES[id], old = await read(env, 'sub', uid);
  const c = await stripe(env, 'POST', '/checkout/sessions', {
    mode: 'subscription', client_reference_id: uid, success_url: origin + '/paid', cancel_url: origin + '/unpaid',
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': String(p.cents),
    'line_items[0][price_data][recurring][interval]': id, 'line_items[0][price_data][product_data][name]': p.name,
    ...(old && old.customer ? { customer: old.customer } : {})
  });
  await write(env, 'pay', uid, [c.id].concat((await read(env, 'pay', uid)) || []).slice(0, 3));
  return { url: c.url };
}
async function cancel(env, uid) {
  const s = await read(env, 'sub', uid); if (!s) throw fail('No subscription found', 404);
  const r = await stripe(env, 'POST', '/subscriptions/' + encodeURIComponent(s.id), { cancel_at_period_end: 'true' });
  await write(env, 'sub', uid, Object.assign(s, subInfo(r), { checked: Date.now() }));
  return { ok: true };
}
async function useCode(env, uid, body, req) {
  const want = env.CODE_HASH || CODE_HASH;
  if (env.CODES === 'off') throw fail('That code does not work', 403);
  if (!(await allow(env, 'code', req, 10, 3600))) throw fail('Too many tries. Try again later.', 429);
  const k = String(body.key || '');
  if (!/^[a-f0-9]{64}$/.test(k) || (await sha256(Uint8Array.from(k.match(/../g), (x) => parseInt(x, 16)))) !== want) throw fail('That code does not work', 403);
  const f = await read(env, 'free', uid);
  if (!f) {
    if ((await count(env, 'free_count', 0)) >= (Number(env.CODE_MAX) || 5)) throw fail('That code is used up', 403);
    await count(env, 'free_count', 1);
  }
  await write(env, 'free', uid, { hash: want, at: Date.now() });
  return { active: true, free: true };
}

// ================= Enable Banking (Europe) =================
async function eb(env, method, path, body, extra) {
  if (!env.EB_APP_ID || !env.EB_PRIVATE_KEY) throw fail('Bank connections are not open yet', 503);
  const res = await fetch(EB + path, {
    method, headers: { authorization: 'Bearer ' + (await jwt(env)), 'content-type': 'application/json', ...(extra || {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}
const ebErr = (r) => fail(r.data.message || r.data.detail || ('Bank service error ' + r.status), r.status === 402 ? 502 : r.status);
async function banks(env, body) {
  const c = COUNTRIES.includes(body.country) ? body.country : 'LV', k = 'banks:' + c;
  const hit = await env.STORE.get(k); if (hit) return JSON.parse(hit);
  const r = await eb(env, 'GET', `/aspsps?country=${c}&psu_type=personal`); if (!r.ok) throw ebErr(r);
  const list = (r.data.aspsps || []).filter((a) => !a.psu_types || a.psu_types.includes('personal')).map((a) => a.name);
  const top = ['Swedbank', 'SEB', 'Citadele', 'Luminor', 'LHV', 'Revolut'], rank = (n) => { const i = top.findIndex((t) => n.startsWith(t)); return i < 0 ? 99 : i; };
  list.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  await env.STORE.put(k, JSON.stringify(list), { expirationTtl: 86400 });
  return list;
}
async function ebStart(env, uid, body, origin) {
  const st = String(body.state || ''), country = COUNTRIES.includes(body.country) ? body.country : 'LV';
  if (!/^[a-f0-9]{40}$/.test(st)) throw fail('Bad request');
  const make = (days) => ({
    access: { valid_until: new Date(Date.now() + days * 864e5).toISOString() },
    aspsp: { name: String(body.bank || '').slice(0, 100), country }, state: st, redirect_url: origin + '/callback', psu_type: 'personal'
  });
  let r = await eb(env, 'POST', '/auth', make(180));
  if (!r.ok) r = await eb(env, 'POST', '/auth', make(90)); // some banks allow a shorter time only
  if (!r.ok) throw ebErr(r);
  await env.STORE.put('pending:' + st, JSON.stringify({ uid }), { expirationTtl: 3600 });
  return { url: r.data.url };
}
async function ebCallback(env, url, html) {
  const st = url.searchParams.get('state') || '', code = url.searchParams.get('code'), err = url.searchParams.get('error');
  const p = st && JSON.parse((await env.STORE.get('pending:' + st)) || 'null');
  if (!p) return html('<h1>Link expired</h1><p>Go back to CBudget and connect your bank again.</p>', 400);
  await env.STORE.delete('pending:' + st);
  const put = (o) => env.STORE.put('claim:' + st, JSON.stringify({ uid: p.uid, ...o }), { expirationTtl: 3600 });
  if (err || !code) { await put({ error: String(url.searchParams.get('error_description') || err || 'Cancelled').slice(0, 200) }); return html('<h1>Not connected</h1><p>Go back to CBudget and try again.</p>'); }
  const r = await eb(env, 'POST', '/sessions', { code });
  if (!r.ok) { await put({ error: ebErr(r).message }); return html('<h1>Something went wrong</h1><p>Go back to CBudget and try again.</p>', 502); }
  // one bank per user: the one before is closed
  const old = await read(env, 'eb', p.uid);
  if (old && old.session_id && old.session_id !== r.data.session_id) await eb(env, 'DELETE', '/sessions/' + encodeURIComponent(old.session_id)).catch(() => {});
  await write(env, 'eb', p.uid, { session_id: r.data.session_id, accounts: (r.data.accounts || []).map((a) => a.uid) });
  await env.STORE.put('undo:' + st, JSON.stringify({ uid: p.uid, session_id: r.data.session_id }), { expirationTtl: 3600 });
  await put({ session: r.data });
  // Somebody else could have sent you this login. Whoever sees this page can take it back.
  return html(`<h1>Connected</h1><p>Go back to CBudget. It picks up your bank by itself.</p>
    <form method="post" action="/undo?state=${encodeURIComponent(st)}" style="margin-top:60px"><p>Did you not start this in your own CBudget app?</p><button>Disconnect</button></form>`);
}
async function undo(env, url, html) {
  const st = url.searchParams.get('state') || '', u = JSON.parse((await env.STORE.get('undo:' + st)) || 'null');
  if (!u) return html('<h1>Link expired</h1><p>You can disconnect in your bank too.</p>', 400);
  await eb(env, 'DELETE', '/sessions/' + encodeURIComponent(u.session_id));
  const cur = await read(env, 'eb', u.uid); if (cur && cur.session_id === u.session_id) await env.STORE.delete('eb:' + u.uid);
  await env.STORE.delete('claim:' + st); await env.STORE.delete('undo:' + st);
  return html('<h1>Disconnected</h1><p>The access to your bank is closed.</p>');
}
async function ebTransactions(env, uid, body, req) {
  // the bank keys are shared, so everyone gets only the accounts of their own login
  const mine = await read(env, 'eb', uid);
  if (!mine || !mine.accounts.includes(body.account_uid)) throw fail('Connect your bank again in Settings', 403);
  if (!/^\d{4}-\d\d-\d\d$/.test(body.date_from || '')) throw fail('Bad date');
  const psu = { 'psu-ip-address': req.headers.get('cf-connecting-ip') || '', 'psu-user-agent': req.headers.get('user-agent') || 'CBudget' }; // the user is there: no 4 a day limit
  const all = [];
  for (let pg = 0, cont = ''; pg < 30; pg++) {
    const q = new URLSearchParams({ date_from: body.date_from }); if (cont) q.set('continuation_key', cont);
    const r = await eb(env, 'GET', `/accounts/${encodeURIComponent(body.account_uid)}/transactions?${q}`, null, psu);
    if (!r.ok) throw ebErr(r);
    all.push(...(r.data.transactions || [])); cont = r.data.continuation_key; if (!cont) break;
  }
  return all;
}
let keyFor = '', keyObj = null;
const b64url = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
async function jwt(env) {
  if (keyFor !== env.EB_PRIVATE_KEY) {
    const der = Uint8Array.from(atob(env.EB_PRIVATE_KEY.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    keyObj = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); keyFor = env.EB_PRIVATE_KEY;
  }
  const now = Math.floor(Date.now() / 1000), enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const t = enc({ typ: 'JWT', alg: 'RS256', kid: env.EB_APP_ID }) + '.' + enc({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + 3600 });
  return t + '.' + b64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyObj, new TextEncoder().encode(t))));
}

// ================= Plaid (USA) =================
async function plaid(env, path, body) {
  if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET) throw fail('US bank connections are not open yet', 503);
  const res = await fetch((env.PLAID_ENV === 'sandbox' ? 'https://sandbox.plaid.com' : 'https://production.plaid.com') + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body })
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}
function plaidErr(r) {
  const c = r.data.error_code || '';
  if (c === 'ITEM_LOGIN_REQUIRED') return fail('Bank login expired: reconnect in Settings', 403);
  if (c === 'PRODUCT_NOT_READY') return fail('Your bank is still preparing the data, try again in a minute', 503);
  return fail(r.data.display_message || r.data.error_message || 'Bank service error ' + r.status, 502);
}
async function plaidStart(env, uid, origin) {
  const it = await read(env, 'plaid', uid);
  const q = { client_name: 'CBudget', language: 'en', country_codes: ['US'], user: { client_user_id: uid }, redirect_uri: origin + '/plaid/link' };
  if (it) q.access_token = it.access_token; // the same bank again: no second paid login
  else {
    if ((await count(env, 'plaid_count', 0)) >= (Number(env.PLAID_MAX_ITEMS) || 10)) throw fail('US bank connections are full right now', 409);
    q.products = ['transactions']; q.transactions = { days_requested: 90 };
  }
  const r = await plaid(env, '/link/token/create', q); if (!r.ok) throw plaidErr(r);
  const k = rand();
  await env.STORE.put('plaidlink:' + k, JSON.stringify({ token: r.data.link_token, uid }), { expirationTtl: 3600 });
  return { url: origin + '/plaid/link?k=' + k };
}
async function plaidLinkPage(env, req, url, html) {
  // back from the bank's own login page: the cookie of the first visit tells which login to go on with
  const oauth = url.searchParams.get('oauth_state_id'), ck = ((req.headers.get('cookie') || '').match(/(?:^|;\s*)bk=([a-f0-9]+)/) || [])[1];
  const k = url.searchParams.get('k') || (oauth ? ck : ''), link = k && JSON.parse((await env.STORE.get('plaidlink:' + k)) || 'null');
  if (!link) return html('<h1>Link expired</h1><p>Go back to CBudget and connect your bank again.</p>', 400);
  const cfg = JSON.stringify({ token: link.token, k, received: oauth ? url.href : null }).replace(/</g, '\\u003c');
  return html(`<h1>Connect your bank</h1><p id="msg">Opening the bank login. Go on only if you started this in your own CBudget app.</p>
<script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>
<script>
const cfg = ${cfg}, msg = document.getElementById('msg');
const opts = { token: cfg.token,
  onSuccess: async (public_token) => {
    msg.textContent = 'Finishing...';
    try {
      const r = await fetch('/plaid/done?k=' + encodeURIComponent(cfg.k), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ public_token }) });
      const d = await r.json(); msg.textContent = r.ok ? 'Connected. Go back to CBudget.' : 'Failed: ' + (d.error || r.status);
    } catch (e) { msg.textContent = 'Failed. Try again.'; }
  },
  onExit: () => { msg.textContent = 'Closed. Go back to CBudget to try again.'; } };
if (cfg.received) opts.receivedRedirectUri = cfg.received;
Plaid.create(opts).open();
</script>`, 200, { 'set-cookie': `bk=${k}; Path=/plaid; Max-Age=3600; Secure; HttpOnly; SameSite=Lax` });
}
async function plaidDone(env, url, req, json) {
  const k = url.searchParams.get('k') || '', link = k && JSON.parse((await env.STORE.get('plaidlink:' + k)) || 'null');
  if (!link) throw fail('Link expired, start again in the app');
  const body = await req.json().catch(() => ({}));
  let it = await read(env, 'plaid', link.uid);
  if (it) it.connectedAt = Date.now();
  else {
    const ex = await plaid(env, '/item/public_token/exchange', { public_token: body.public_token }); if (!ex.ok) throw plaidErr(ex);
    it = { access_token: ex.data.access_token, item_id: ex.data.item_id, connectedAt: Date.now() };
    await count(env, 'plaid_count', 1);
  }
  const acc = await plaid(env, '/accounts/get', { access_token: it.access_token });
  if (acc.ok) it.accounts = (acc.data.accounts || []).map((a) => ({ uid: a.account_id, name: a.name || a.official_name || '', mask: a.mask || '', type: a.type, subtype: a.subtype }));
  await write(env, 'plaid', link.uid, it); await env.STORE.delete('plaidlink:' + k);
  return json({ ok: true });
}
async function plaidTransactions(env, uid, body) {
  const it = await read(env, 'plaid', uid); if (!it) throw fail('Connect your bank in Settings');
  if (!/^\d{4}-\d\d-\d\d$/.test(body.date_from || '')) throw fail('Bad date');
  const all = [];
  for (let pg = 0, total = Infinity; all.length < total && pg < 40; pg++) {
    const r = await plaid(env, '/transactions/get', { access_token: it.access_token, start_date: body.date_from, end_date: new Date().toISOString().slice(0, 10),
      options: { count: 250, offset: all.length, ...(body.account_uid ? { account_ids: [body.account_uid] } : {}) } });
    if (!r.ok) throw plaidErr(r);
    total = r.data.total_transactions || 0; const b = r.data.transactions || []; all.push(...b); if (!b.length) break;
  }
  return all.map(normalizePlaidTx);
}
// Plaid amounts are positive for money leaving the account. Same shape as the European banks.
function normalizePlaidTx(t) {
  const out = t.amount > 0, name = t.merchant_name || t.name || '';
  const tx = {
    transaction_id: t.transaction_id, transaction_amount: { amount: String(Math.abs(t.amount)), currency: t.iso_currency_code || t.unofficial_currency_code || 'USD' },
    credit_debit_indicator: out ? 'DBIT' : 'CRDT', booking_date: t.date, value_date: t.authorized_date || t.date,
    remittance_information: t.name ? [t.name] : [], status: t.pending ? 'PDNG' : 'BOOK', pending_ref: t.pending_transaction_id || null
  };
  if (out) tx.creditor = { name }; else tx.debtor = { name };
  return tx;
}

function page(body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CBudget</title>
<style>body{font:17px/1.5 system-ui,-apple-system,sans-serif;background:#101312;color:#eef2ef;margin:0;padding:48px 24px;text-align:center}h1{font-size:24px}p{color:#aab4af}button{font:inherit;color:#eef2ef;background:#2a312e;border:0;border-radius:12px;padding:10px 18px}</style></head><body>${body}</body></html>`;
}
