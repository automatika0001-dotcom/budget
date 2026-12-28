// Run: node tests/worker-public.test.mjs   (mocks Enable Banking, Plaid, Stripe and Cloudflare KV)
import worker from '../worker-public/worker.js';
import assert from 'node:assert';
import { generateKeyPairSync, createHash, randomBytes } from 'node:crypto';
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok  ' + name); };
const kv = new Map();
const STORE = { async get(k) { return kv.has(k) ? kv.get(k) : null; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); } };
const key = randomBytes(32); // a made-up access code for the test
const env = { STORE, ALLOWED_ORIGIN: 'https://me.github.io', CODE_HASH: createHash('sha256').update(key).digest('hex'), CODE_MAX: '1',
  EB_APP_ID: 'app-pub', EB_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
  PLAID_CLIENT_ID: 'cid', PLAID_SECRET: 'sec', PLAID_ENV: 'sandbox', STRIPE_SECRET_KEY: 'sk_test' };
const B = 'https://pub.example.workers.dev';
const U = (c) => ({ uid: c.repeat(32), secret: c.repeat(64) });
const post = async (u, path, body, e = env) => { const r = await worker.fetch(new Request(B + path, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4', ...(u ? { 'x-user': u.uid, authorization: 'Bearer ' + u.secret } : {}) }, body: JSON.stringify(body || {}) }), e); return { s: r.status, d: await r.json().catch(() => ({})) }; };
const get = async (path) => { const r = await worker.fetch(new Request(B + path), env); return { s: r.status, x: await r.text() }; };
const out = []; let sub = null, sess = 0; const day = 86400;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), m = init.method || 'GET'; out.push({ u, m, body: init.body });
  const ok = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (u.includes('/aspsps')) return ok({ aspsps: [{ name: 'Zeta' }, { name: 'SEB' }, { name: 'Swedbank' }, { name: 'Firm', psu_types: ['business'] }] });
  if (u.endsWith('/auth')) return ok({ url: 'https://bank/login' });
  if (u.includes('enablebanking') && u.endsWith('/sessions') && m === 'POST') { sess++; return ok({ session_id: 's' + sess, accounts: [{ uid: 'acc' + sess }], access: {} }); }
  if (u.includes('/sessions/s') && m === 'DELETE') return ok({});
  if (u.includes('/transactions?')) return ok({ transactions: [{ id: 1 }] });
  if (u.includes('stripe') && u.endsWith('/checkout/sessions')) return ok({ id: 'cs_1', url: 'https://pay/1' });
  if (u.includes('/checkout/sessions/cs_1')) return ok({ status: sub ? 'complete' : 'open', subscription: sub && 'sub_1', customer: 'cus_1', client_reference_id: 'x' });
  if (u.includes('/subscriptions/sub_1')) { if (m === 'DELETE') sub.status = 'canceled'; if (m === 'POST') sub.cancel_at_period_end = true; return ok(sub); }
  throw new Error('unexpected ' + m + ' ' + u);
};
const a = U('a'), b = U('b'), c = U('c');

await t('no plan: no bank, no backup upload; restoring stays possible', async () => {
  for (const p of ['/start', '/transactions', '/plaid/start', '/backup/put']) assert.equal((await post(a, p, {})).s, 402, p);
  assert.equal((await post(a, '/backup/get')).s, 404);
  assert.equal((await post({ uid: a.uid, secret: 'z'.repeat(64) }, '/sub/status')).s, 401);
  assert.deepEqual((await post(a, '/banks', { country: 'LV' })).d.banks, ['Swedbank', 'SEB', 'Zeta']);
});
await t('payment: checkout for the right price, then active until the paid time', async () => {
  assert.equal((await post(a, '/sub/checkout', { plan: 'year' })).d.url, 'https://pay/1');
  const q = new URLSearchParams(out.find((x) => x.u.endsWith('/checkout/sessions')).body);
  assert.equal(q.get('line_items[0][price_data][unit_amount]'), '960'); assert.equal(q.get('line_items[0][price_data][recurring][interval]'), 'year');
  assert.equal((await post(a, '/sub/status')).d.active, false);
  const end = Math.floor(Date.now() / 1000) + 30 * day;
  sub = { status: 'active', items: { data: [{ current_period_end: end, current_period_start: end - 30 * day, price: { recurring: { interval: 'year' } } }] } };
  const r = (await post(a, '/sub/status')).d; assert.ok(r.active); assert.equal(r.until, end * 1000); assert.equal(r.plan, 'year');
  await post(a, '/sub/cancel'); assert.ok((await post(a, '/sub/status')).d.ends);
});
await t('a renewal that was not paid ends the plan', async () => {
  const s = JSON.parse(kv.get('sub:' + a.uid)), now = Math.floor(Date.now() / 1000);
  kv.set('sub:' + a.uid, JSON.stringify({ ...s, until: Date.now() - 5 * 864e5, checked: 0 }));
  const good = sub; sub = { status: 'past_due', current_period_end: now + 25 * day, current_period_start: now - 5 * day, items: { data: [] } };
  assert.equal((await post(a, '/sub/status')).d.active, false);
  sub = good; kv.set('sub:' + a.uid, JSON.stringify({ ...s, checked: 0 }));
});
const state = (x) => x.repeat(40);
await t('bank: connected through the app, one bank per user, only your own accounts', async () => {
  const go = async (u, st) => { assert.equal((await post(u, '/start', { state: st, bank: 'SEB', country: 'LV' })).d.url, 'https://bank/login'); assert.equal((await get('/callback?state=' + st + '&code=1')).s, 200); };
  await go(a, state('1'));
  assert.equal((await post(b, '/sub/code', { key: key.toString('hex') })).d.free, true);
  assert.equal((await post(b, '/claim', { state: state('1') })).s, 202); // someone else's login
  assert.equal((await post(a, '/claim', { state: state('1') })).d.session_id, 's1');
  assert.equal((await post(a, '/transactions', { account_uid: 'acc1', date_from: '2026-01-01' })).d.transactions.length, 1);
  assert.equal((await post(b, '/transactions', { account_uid: 'acc1', date_from: '2026-01-01' })).s, 403);
  await go(a, state('2')); assert.ok(out.some((x) => x.m === 'DELETE' && x.u.endsWith('/sessions/s1')));
  const r = await worker.fetch(new Request(B + '/undo?state=' + state('2'), { method: 'POST' }), env); assert.equal(r.status, 200);
  assert.ok(!kv.has('eb:' + a.uid)); assert.equal((await post(a, '/claim', { state: state('2') })).s, 202);
});
await t('access code: wrong ones fail, it opens a limited number of accounts, can be switched off', async () => {
  assert.equal((await post(c, '/sub/code', { key: 'f'.repeat(64) })).s, 403);
  assert.equal((await post(c, '/sub/code', { key: key.toString('hex') })).s, 403); // CODE_MAX 1, used by b
  assert.equal((await post(b, '/sub/status', {}, { ...env, CODES: 'off' })).d.active, false);
  for (let i = 0; i < 12; i++) await post(c, '/sub/code', { key: 'e'.repeat(64) });
  assert.equal((await post(c, '/sub/code', { key: 'e'.repeat(64) })).s, 429);
});
await t('changing the password moves everything; delete removes everything and stops the payment', async () => {
  await post(a, '/backup/put', { blob: 'xx', id: 'i' });
  const a2 = U('d'); assert.equal((await post(a, '/account/move', a2)).s, 200);
  assert.equal((await post(a2, '/backup/get')).d.blob, 'xx'); assert.ok((await post(a2, '/sub/status')).d.active);
  sub.cancel_at_period_end = false; kv.set('sub:' + a2.uid, JSON.stringify({ ...JSON.parse(kv.get('sub:' + a2.uid)), ends: false, checked: Date.now() }));
  assert.equal((await post(a2, '/account/delete')).s, 200);
  assert.equal(sub.status, 'canceled'); assert.ok(![...kv.keys()].some((k) => k.endsWith(a2.uid)));
});
await t('without the secrets each part says it is not open yet', async () => {
  const e = { STORE, CODE_HASH: env.CODE_HASH };
  assert.equal((await post(b, '/sub/checkout', {}, { ...e, CODES: 'off' })).s, 503);
  assert.equal((await post(b, '/start', { state: state('3'), bank: 'SEB' }, e)).s, 503);
  assert.equal((await post(b, '/plaid/start', {}, e)).s, 503);
});
console.log(n + ' public server tests passed');
