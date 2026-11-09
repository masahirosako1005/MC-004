'use strict';
const http = require('http');
const path = require('path');
const fs = require('fs');
const { openDb, seedIfEmpty } = require('../src/db');
const { validateLevels } = require('../src/logic/levels');
const { createHandler } = require('../src/router');

const ROOT = path.join(__dirname, '..');
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'seed.json'), 'utf8'));
const DEMO_PASSWORD = 'test-demo-pass-2026';

const LEVELS = validateLevels({
  stampStages: [
    { visits: 1, name: '芽' }, { visits: 2, name: '若葉' }, { visits: 3, name: 'つぼみ' },
    { visits: 5, name: '花' }, { visits: 10, name: '実り' },
  ],
  appRanks: [
    { completions: 1, name: '旅人' }, { completions: 2, name: '顔なじみ' }, { completions: 3, name: '常連' },
    { completions: 5, name: '名誉町民' }, { completions: 10, name: 'N西の殿堂' },
  ],
});

/** メモリ上の DB でサーバーを起動する */
async function startApp() {
  const db = openDb(':memory:');
  seedIfEmpty(db, seed, { demoPassword: DEMO_PASSWORD });
  const uploadDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'passport-uploads-'));
  const ctx = {
    db, levels: LEVELS, publicDir: path.join(ROOT, 'public'), uploadDir, now: () => new Date('2026-04-10T03:00:00Z'),
    appConfig: { demoMode: true, loginLimit: { windowMinutes: 10, maxAttempts: 10 }, maxSessionsPerUser: 5, welcomeBackDays: 180 },
  };
  const server = http.createServer(createHandler(ctx));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, ctx, base, close: () => new Promise((r) => server.close(() => { fs.rmSync(uploadDir, { recursive: true, force: true }); r(); })) };
}

/** Cookie を保持する簡易クライアント */
function client(base) {
  let cookie = '';
  async function req(method, p, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    // 事業者 API には、その事業者のコードを自動で付ける（テストの便宜。付けない確認は fetch を直接使う）
    const bm = /^\/api\/biz\/(\d+)\//.exec(p);
    if (bm && !('x-biz-code' in headers)) {
      const b = seed.businesses.find((x) => x.id === Number(bm[1]));
      if (b && b.accessCode) headers['x-biz-code'] = String(b.accessCode);
    }
    if (method !== 'GET' && !('content-type' in extraHeaders)) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text, headers: res.headers };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, b, h) => req('POST', p, b, h),
    put: (p, b) => req('PUT', p, b),
    patch: (p, b) => req('PATCH', p, b),
    del: (p) => req('DELETE', p),
  };
}

async function registerUser(base, email = 'test@example.com') {
  const c = client(base);
  const r = await c.post('/api/auth/register', { email, password: 'password123', nickname: 'テスト' });
  if (r.status !== 201) throw new Error('register failed ' + JSON.stringify(r.body));
  return c;
}

module.exports = { startApp, client, registerUser, seed, LEVELS, DEMO_PASSWORD };
