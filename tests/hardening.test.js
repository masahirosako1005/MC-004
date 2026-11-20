'use strict';
// セキュリティ対策（S1〜S5）と再訪施策（R1・R3・R5・R8・R10・R13）のテスト
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, registerUser, seed, DEMO_PASSWORD } = require('./helpers');

const spot1 = seed.spots.find((s) => s.businessId === 1);
const biz1code = String(seed.businesses.find((b) => b.id === 1).accessCode);
const route = seed.routes[0];
const routeCodes = route.spotIds.map((id) => seed.spots.find((s) => s.id === id).code);

let app;
test.before(async () => { app = await startApp(); }); // 現在 = 2026-04-10
test.after(async () => { await app.close(); });

async function visit(u, code, date) {
  await u.put('/api/me/demo-date', { date });
  const r = await u.post('/api/checkin', { code, method: 'demo' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('S1 ログインの総当たり：10 回失敗すると 429、正しいパスワードでも止まる', async () => {
  const c = client(app.base);
  await c.post('/api/auth/register', { email: 'lock@example.com', password: 'password123', nickname: 'a' });
  await c.post('/api/auth/logout');
  for (let i = 0; i < 10; i++) assert.equal((await c.post('/api/auth/login', { email: 'lock@example.com', password: `wrong${i}xx` })).status, 401);
  const r = await c.post('/api/auth/login', { email: 'lock@example.com', password: 'password123' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /分後/);
  // 別のメールアドレスには影響しない
  const other = await registerUser(app.base, 'free@example.com');
  assert.equal((await other.get('/api/me')).status, 200);
});

test('S5 セッションの上限：6 回ログインすると最初のセッションは無効', async () => {
  const email = 'sess@example.com';
  const first = client(app.base);
  await first.post('/api/auth/register', { email, password: 'password123', nickname: 's' });
  for (let i = 0; i < 5; i++) {
    const c = client(app.base);
    assert.equal((await c.post('/api/auth/login', { email, password: 'password123' })).status, 200);
  }
  assert.equal((await first.get('/api/me')).status, 401);
});

test('S3 事業者コード：なし・誤りは 401、一覧はコードなしで見られる（デモではヒントつき）', async () => {
  const list = await fetch(`${app.base}/api/biz/businesses`).then((r) => r.json());
  assert.equal(list[0].needsCode, true);
  assert.equal(list[0].demoCode, biz1code);
  assert.equal((await fetch(`${app.base}/api/biz/1/items`)).status, 401);
  assert.equal((await fetch(`${app.base}/api/biz/1/items`, { headers: { 'x-biz-code': '000000' } })).status, 401);
  assert.equal((await fetch(`${app.base}/api/biz/1/items`, { headers: { 'x-biz-code': biz1code } })).status, 200);
  assert.equal((await fetch(`${app.base}/api/biz/1/verify`, { headers: { 'x-biz-code': biz1code } })).status, 200);
  // 事業者 1 のコードで事業者 2 は操作できない
  assert.equal((await fetch(`${app.base}/api/biz/2/items`, { headers: { 'x-biz-code': biz1code } })).status, 401);
  // 書き込みも同様
  const del = await fetch(`${app.base}/api/biz/1/items/1`, { method: 'DELETE', headers: { 'content-type': 'application/json' } });
  assert.equal(del.status, 401);
});

test('S2 デモ機能のオフ：demo の記録・デモ日付・デモ用スポット一覧が 403、me に demoMode=false', async () => {
  const saved = app.ctx.appConfig.demoMode;
  app.ctx.appConfig.demoMode = false;
  try {
    const u = await registerUser(app.base, 'nodemo@example.com');
    assert.equal((await u.get('/api/me')).body.demoMode, false);
    assert.equal((await u.put('/api/me/demo-date', { date: '2026-05-01' })).status, 403);
    assert.equal((await u.post('/api/checkin', { code: spot1.code, method: 'demo' })).status, 403);
    assert.equal((await u.get('/api/checkin/demo-spots')).status, 403);
    assert.equal((await u.post('/api/checkin', { code: spot1.code, method: 'code' })).status, 201, 'コード入力は使える');
    const list = await fetch(`${app.base}/api/biz/businesses`).then((r) => r.json());
    assert.equal(list[0].demoCode, undefined, '本番ではコードのヒントを返さない');
  } finally {
    app.ctx.appConfig.demoMode = saved;
  }
});

test('S4 デモ利用者のパスワードは seed.json に無く、起動時に渡したもので入れる', async () => {
  assert.equal(seed.demoUser.password, undefined);
  const c = client(app.base);
  assert.equal((await c.post('/api/auth/login', { email: seed.demoUser.email, password: DEMO_PASSWORD })).status, 200);
});

test('R1 来訪予定日：保存・変更でき、次の一歩にカウントダウンが出る', async () => {
  const u = await registerUser(app.base, 'plan@example.com');
  const item = (await u.get('/api/seasonal?month=5')).body.items[0];
  assert.equal((await u.post('/api/wishes', { itemId: item.id, plannedDate: '2026-04-30' })).status, 201);
  const w = (await u.get('/api/wishes')).body.find((x) => x.itemId === item.id);
  assert.equal(w.plannedDate, '2026-04-30');
  await u.put('/api/me/demo-date', { date: '2026-04-20' });
  const steps = (await u.get('/api/next-steps')).body;
  assert.equal(steps[0].title, 'N西まで、あと 10 日');
  assert.equal((await u.patch(`/api/wishes/${w.id}`, { plannedDate: '2026-04-20' })).status, 200);
  assert.match((await u.get('/api/next-steps')).body[0].title, /今日は N西へ行く日/);
  assert.equal((await u.patch(`/api/wishes/${w.id}`, { plannedDate: '2026-02-30' })).status, 400);
  assert.equal((await u.patch(`/api/wishes/${w.id}`, { plannedDate: null })).status, 200);
  assert.equal((await u.get('/api/wishes')).body.find((x) => x.id === w.id).plannedDate, null);
});

test('R3 早期予約特典：保存してから対象期間に来訪すると 1 回だけ。保存していない人には出ない', async () => {
  const biz = client(app.base);
  const id = (await biz.post('/api/biz/1/items', { spotId: spot1.id, month: 7, title: '夏の早期予約', startDate: '2026-07-10', endDate: '2026-07-20', earlyCoupon: '早期予約でかき氷サービス' })).body.id;
  const saver = await registerUser(app.base, 'early-a@example.com');
  const other = await registerUser(app.base, 'early-b@example.com');
  await saver.post('/api/wishes', { itemId: id });
  const r1 = await visit(saver, spot1.code, '2026-07-12');
  const early = r1.rewards.find((x) => x.kind === 'early');
  assert.ok(early, '早期予約特典を獲得');
  assert.equal(early.coupon, '早期予約でかき氷サービス');
  assert.equal((await saver.get('/api/wishes')).body.find((w) => w.itemId === id).done, true, '次やりたいは達成に');
  const r2 = await visit(saver, spot1.code, '2026-07-13');
  assert.ok(!r2.rewards.some((x) => x.kind === 'early'), '同じ月は 1 回');
  const r3 = await visit(other, spot1.code, '2026-07-12');
  assert.ok(!r3.rewards.some((x) => x.kind === 'early'), '保存していない人には出ない');
  // 利用者のイベントカードにも出る
  const ev = (await other.get('/api/seasonal?month=7')).body.items.find((i) => i.id === id);
  assert.equal(ev.earlyCoupon, '早期予約でかき氷サービス');
});

test('R5 近くの次の一歩：ルートの残りが 2 か所以内なら結果に含む', async () => {
  const u = await registerUser(app.base, 'near@example.com');
  const r1 = await visit(u, routeCodes[0], '2026-06-01');
  assert.ok(r1.nextNearby.length >= 1);
  assert.equal(r1.nextNearby[0].routeName, route.name);
  assert.equal(r1.nextNearby[0].left, route.spotIds.length - 1);
  const r2 = await visit(u, routeCodes[1], '2026-06-02');
  assert.equal(r2.nextNearby.filter((x) => x.routeName === route.name).length, 1);
});

test('R8 1 年前の今日：前後 3 日の来訪を返す', async () => {
  const u = await registerUser(app.base, 'anniv@example.com');
  await visit(u, spot1.code, '2025-04-12');
  await visit(u, spot1.code, '2025-04-30');
  await u.put('/api/me/demo-date', { date: '2026-04-10' });
  const a = (await u.get('/api/anniversary')).body;
  assert.equal(a.length, 1);
  assert.equal(a[0].yearsAgo, 1);
  assert.equal(a[0].date, '2025-04-12');
  assert.equal(a[0].spotName, spot1.name);
});

test('R10 おかえり特典：事業者が設定し、2 回以上来た人が 180 日以上空けて再訪すると 1 回', async () => {
  const biz = client(app.base);
  assert.equal((await biz.put('/api/biz/1/welcome', { coupon: 'おかえりコーヒー1杯' })).status, 200);
  assert.equal((await biz.get('/api/biz/1/verify')).body.welcomeBackCoupon, 'おかえりコーヒー1杯');
  const u = await registerUser(app.base, 'welcome@example.com');
  await visit(u, spot1.code, '2025-01-05');
  await visit(u, spot1.code, '2025-01-20');
  const soon = await visit(u, spot1.code, '2025-03-01');
  assert.ok(!soon.rewards.some((x) => x.kind === 'welcome'), '間が短いと出ない');
  const back = await visit(u, spot1.code, '2025-09-10');
  const w = back.rewards.find((x) => x.kind === 'welcome');
  assert.ok(w, 'おかえり特典を獲得');
  assert.equal(w.coupon, 'おかえりコーヒー1杯');
  const again = await visit(u, spot1.code, '2025-09-11');
  assert.ok(!again.rewards.some((x) => x.kind === 'welcome'));
  assert.equal((await biz.put('/api/biz/1/welcome', { coupon: '' })).body.welcomeBackCoupon, null);
  assert.equal((await biz.put('/api/biz/1/welcome', { coupon: 'あ'.repeat(51) })).status, 400);
});

test('R13 お知らせの効果：送信後に来訪した対象者の数', async () => {
  const biz = client(app.base);
  const item = (await biz.get('/api/biz/1/items')).body[0];
  const a = await registerUser(app.base, 'eff-a@example.com');
  const b = await registerUser(app.base, 'eff-b@example.com');
  await a.post('/api/wishes', { itemId: item.id });
  await b.post('/api/wishes', { itemId: item.id });
  const n = await biz.post('/api/biz/1/notices', { target: 'savers', itemId: item.id, message: '効果テスト' });
  assert.equal(n.status, 201);
  await a.put('/api/me/demo-date', { date: null });
  await a.post('/api/checkin', { code: spot1.code, method: 'demo' });
  const list = (await biz.get('/api/biz/1/notices')).body;
  const mine = list.find((x) => x.id === n.body.id);
  assert.equal(mine.visitedAfter, 1);
  assert.ok(mine.recipients >= 2);
});

/** 画面・API・見つからないとき、のそれぞれの応答ヘッダー */
async function headersOfEachKind() {
  const paths = ['/', '/api/biz/businesses', '/no-such-file.html', '/api/no-such-api'];
  return Promise.all(paths.map(async (p) => (await fetch(app.base + p)).headers));
}

test('S8 埋め込みの禁止：既定ではどの応答も、他のページへの埋め込みを禁止する', async () => {
  for (const h of await headersOfEachKind()) {
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(h.get('x-content-type-options'), 'nosniff');
  }
});

test('S8 埋め込みの許可：設定がオンのときだけ、同じサーバーのページへの埋め込みを許可する', async () => {
  app.ctx.appConfig.allowSameOriginEmbedding = true;
  try {
    for (const h of await headersOfEachKind()) {
      assert.equal(h.get('x-frame-options'), 'SAMEORIGIN');
      assert.match(h.get('content-security-policy'), /frame-ancestors 'self'/);
      assert.doesNotMatch(h.get('content-security-policy'), /frame-ancestors [^;]*(\*|http)/, '他のサーバーには許可しない');
    }
  } finally {
    delete app.ctx.appConfig.allowSameOriginEmbedding;
  }
});
