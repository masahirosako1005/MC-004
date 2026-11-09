'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, registerUser, seed, DEMO_PASSWORD } = require('./helpers');

let app;
test.before(async () => { app = await startApp(); });
test.after(async () => { await app.close(); });

const code = (i) => seed.spots[i].code;
// ルート1（シードの先頭ルート）のスポットのコード
const route1Codes = () => seed.routes[0].spotIds.map((id) => seed.spots.find((s) => s.id === id).code);

// ---------------- 認証 ----------------
test('認証：登録→me→ログアウト→未ログインは 401', async () => {
  const c = await registerUser(app.base, 'auth1@example.com');
  const me = await c.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.nickname, 'テスト');
  assert.equal(me.body.rank, 0);
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  assert.equal((await c.get('/api/me')).status, 401);
});

test('認証：Cookie は HttpOnly・SameSite=Strict', async () => {
  const c = client(app.base);
  const r = await c.post('/api/auth/register', { email: 'cookie@example.com', password: 'password123', nickname: 'a' });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Strict/);
});

test('認証：重複登録は 409、誤ったパスワードは共通メッセージで 401', async () => {
  await registerUser(app.base, 'dup@example.com');
  const c = client(app.base);
  assert.equal((await c.post('/api/auth/register', { email: 'DUP@example.com', password: 'password123', nickname: 'x' })).status, 409);
  const bad1 = await c.post('/api/auth/login', { email: 'dup@example.com', password: 'wrongpass1' });
  const bad2 = await c.post('/api/auth/login', { email: 'none@example.com', password: 'wrongpass1' });
  assert.equal(bad1.status, 401);
  assert.equal(bad1.body.error, bad2.body.error);
  assert.equal((await c.post('/api/auth/login', { email: 'dup@example.com', password: 'password123' })).status, 200);
});

test('認証：デモ利用者でログインできる', async () => {
  const c = client(app.base);
  const r = await c.post('/api/auth/login', { email: seed.demoUser.email, password: DEMO_PASSWORD });
  assert.equal(r.status, 200);
});

test('入力値検証：メール形式・パスワード長・ニックネーム長', async () => {
  const c = client(app.base);
  assert.equal((await c.post('/api/auth/register', { email: 'bad', password: 'password123', nickname: 'a' })).status, 400);
  assert.equal((await c.post('/api/auth/register', { email: 'a@b.cd', password: 'short', nickname: 'a' })).status, 400);
  assert.equal((await c.post('/api/auth/register', { email: 'a@b.cd', password: 'password123', nickname: 'あ'.repeat(21) })).status, 400);
  assert.equal((await c.post('/api/auth/register', { email: 'a@b.cd', password: 'password123', nickname: '   ' })).status, 400);
});

// ---------------- CSRF・その他の安全対策 ----------------
test('CSRF：JSON 以外・別オリジンの変更系リクエストは拒否', async () => {
  const c = await registerUser(app.base, 'csrf@example.com');
  assert.equal((await c.post('/api/checkin', { code: code(0), method: 'demo' }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await c.post('/api/checkin', { code: code(0), method: 'demo' }, { origin: 'http://evil.example' })).status, 403);
});

test('静的配信：public の外は読めない、セキュリティヘッダーが付く', async () => {
  const r1 = await fetch(app.base + '/%2e%2e/server.js');
  assert.equal(r1.status, 404);
  const r2 = await fetch(app.base + '/..%5cserver.js');
  assert.equal(r2.status, 404);
  const r3 = await fetch(app.base + '/');
  assert.equal(r3.status, 200);
  assert.match(r3.headers.get('content-security-policy'), /default-src 'self'/);
});

test('不正な JSON・大きすぎる本文はエラー', async () => {
  const r = await fetch(app.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(r.status, 400);
  const big = await fetch(app.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(20000) }) });
  assert.equal(big.status, 413);
});

// ---------------- 来訪・スタンプ ----------------
test('来訪：初回で段階1＋特典、同日2回目は 409', async () => {
  const c = await registerUser(app.base, 'visit1@example.com');
  const r = await c.post('/api/checkin', { code: code(0), method: 'qr', lat: 35.1, lng: 135.1 });
  assert.equal(r.status, 201);
  assert.equal(r.body.stage, 1);
  assert.equal(r.body.stageUp, true);
  assert.equal(r.body.rewards.length, 1);
  assert.equal(r.body.rewards[0].coupon, seed.spots[0].revisitCoupon);
  assert.equal(r.body.locationKnown, true);
  const again = await c.post('/api/checkin', { code: code(0), method: 'qr' });
  assert.equal(again.status, 409);
});

test('来訪：コードは大文字小文字を区別しない、不正コードは 404、位置不明でも記録', async () => {
  const c = await registerUser(app.base, 'visit2@example.com');
  assert.equal((await c.post('/api/checkin', { code: 'NS-XXXXXX', method: 'code' })).status, 404);
  const r = await c.post('/api/checkin', { code: code(1).toLowerCase(), method: 'code', lat: 999, lng: 'x' });
  assert.equal(r.status, 201);
  assert.equal(r.body.locationKnown, false);
  assert.equal((await c.post('/api/checkin', { code: code(1), method: 'hack' })).status, 400);
});

test('スタンプ成長：日付を変えて 1,2,3,5 回目で段階が上がり、4 回目は上がらない', async () => {
  const c = await registerUser(app.base, 'grow@example.com');
  const results = [];
  for (let d = 1; d <= 5; d++) {
    await c.put('/api/me/demo-date', { date: `2026-05-0${d}` });
    results.push((await c.post('/api/checkin', { code: code(2), method: 'demo' })).body);
  }
  assert.deepEqual(results.map((r) => r.stage), [1, 2, 3, 3, 4]);
  assert.deepEqual(results.map((r) => r.stageUp), [true, true, true, false, true]);
  const pp = await c.get('/api/passport');
  assert.equal(pp.body.rewards.filter((r) => r.kind === 'stamp').length, 4);
});

// ---------------- 回遊 ----------------
test('回遊：同じ月の中で全スポット訪問で完了＋特典＋アプリ段階1', async () => {
  const c = await registerUser(app.base, 'route1@example.com');
  const codes = route1Codes();
  let last;
  for (const [i, cd] of codes.entries()) {
    await c.put('/api/me/demo-date', { date: `2026-06-1${i}` });
    last = (await c.post('/api/checkin', { code: cd, method: 'demo' })).body;
  }
  assert.equal(last.completedRoutes.length >= 1, true);
  assert.equal(last.completedRoutes[0].id, seed.routes[0].id);
  assert.ok(last.rewards.some((r) => r.kind === 'route'));
  assert.equal(last.rank, 1);
  assert.equal(last.rankUp, true);
});

test('回遊：月をまたぐと完了しない', async () => {
  const c = await registerUser(app.base, 'route2@example.com');
  const codes = route1Codes();
  await c.put('/api/me/demo-date', { date: '2026-06-30' });
  await c.post('/api/checkin', { code: codes[0], method: 'demo' });
  await c.put('/api/me/demo-date', { date: '2026-07-01' });
  let last;
  for (const cd of codes.slice(1)) last = (await c.post('/api/checkin', { code: cd, method: 'demo' })).body;
  assert.equal(last.completedRoutes.length, 0);
  const routes = (await c.get('/api/routes')).body;
  const r1 = routes.routes.find((r) => r.id === seed.routes[0].id);
  assert.equal(r1.progress.visited, codes.length - 1);
});

test('回遊：同じ月に 2 周しても 1 回、翌月は再び数える', async () => {
  const c = await registerUser(app.base, 'route3@example.com');
  const codes = route1Codes();
  const lap = async (days) => {
    let last;
    for (const [i, cd] of codes.entries()) {
      await c.put('/api/me/demo-date', { date: days[i] });
      last = (await c.post('/api/checkin', { code: cd, method: 'demo' })).body;
    }
    return last;
  };
  const a = await lap(['2026-08-01', '2026-08-02', '2026-08-03']);
  assert.equal(a.completions, 1);
  const b = await lap(['2026-08-11', '2026-08-12', '2026-08-13']);
  assert.equal(b.completedRoutes.length, 0);
  assert.equal(b.completions, 1);
  const c2 = await lap(['2026-09-01', '2026-09-02', '2026-09-03']);
  assert.equal(c2.completedRoutes.length, 1);
  assert.equal(c2.completions, 2);
  assert.equal(c2.rank, 2);
});

// ---------------- 季節・次やりたい・デモ日付 ----------------
test('季節の楽しみ：実効日付の月で返り、month 指定もできる', async () => {
  const c = await registerUser(app.base, 'season@example.com');
  const r = await c.get('/api/seasonal');
  assert.equal(r.body.month, 4); // now = 2026-04-10
  assert.ok(r.body.items.every((i) => i.month === 4));
  await c.put('/api/me/demo-date', { date: '2026-10-01' });
  assert.equal((await c.get('/api/seasonal')).body.month, 10);
  assert.equal((await c.get('/api/seasonal?month=12')).body.month, 12);
  assert.equal((await c.get('/api/seasonal?month=13')).status, 400);
});

test('デモ日付：不正な日付は 400、null で今日に戻る、利用者ごと', async () => {
  const a = await registerUser(app.base, 'demoA@example.com');
  const b = await registerUser(app.base, 'demoB@example.com');
  assert.equal((await a.put('/api/me/demo-date', { date: '2026-02-30' })).status, 400);
  await a.put('/api/me/demo-date', { date: '2026-12-24' });
  assert.equal((await a.get('/api/me')).body.date, '2026-12-24');
  assert.equal((await b.get('/api/me')).body.date, '2026-04-10');
  await a.put('/api/me/demo-date', { date: null });
  assert.equal((await a.get('/api/me')).body.isDemoDate, false);
});

test('次やりたい：季節の楽しみから保存、重複は 409、達成・削除、他人のは操作不可', async () => {
  const a = await registerUser(app.base, 'wishA@example.com');
  const b = await registerUser(app.base, 'wishB@example.com');
  const item = (await a.get('/api/seasonal?month=7')).body.items[0];
  const r = await a.post('/api/wishes', { itemId: item.id, memo: '絶対行く' });
  assert.equal(r.status, 201);
  assert.equal((await a.post('/api/wishes', { itemId: item.id })).status, 409);
  const free = await a.post('/api/wishes', { spotId: 1, month: 11, memo: '紅葉を見る' });
  assert.equal(free.status, 201);
  assert.equal((await a.post('/api/wishes', { spotId: 1, month: 11, memo: '' })).status, 400);
  assert.equal((await b.patch(`/api/wishes/${r.body.id}`, { done: true })).status, 404);
  assert.equal((await b.del(`/api/wishes/${r.body.id}`)).status, 404);
  assert.equal((await a.patch(`/api/wishes/${r.body.id}`, { done: true })).status, 200);
  const list = (await a.get('/api/wishes')).body;
  assert.equal(list.length, 2);
  assert.equal(list.find((w) => w.id === r.body.id).done, true);
  assert.equal((await a.del(`/api/wishes/${free.body.id}`)).status, 200);
});

// ---------------- 特典 ----------------
test('特典：使用済みにでき、2 回目は 409、他人のは 404', async () => {
  const a = await registerUser(app.base, 'rewA@example.com');
  const b = await registerUser(app.base, 'rewB@example.com');
  const r = await a.post('/api/checkin', { code: code(3), method: 'demo' });
  const rid = r.body.rewards[0].id;
  assert.equal((await b.post(`/api/rewards/${rid}/use`)).status, 404);
  assert.equal((await a.post(`/api/rewards/${rid}/use`)).status, 200);
  assert.equal((await a.post(`/api/rewards/${rid}/use`)).status, 409);
  const pp = (await a.get('/api/passport')).body;
  assert.equal(pp.rewards.find((x) => x.id === rid).used, true);
});

// ---------------- 事業者 ----------------
test('事業者：季節の楽しみを登録・削除でき、利用者の一覧に出る', async () => {
  const biz = client(app.base);
  const list = (await biz.get('/api/biz/businesses')).body;
  assert.ok(list.length > 0);
  const bid = list[0].id;
  const spots = (await biz.get(`/api/biz/${bid}/spots`)).body;
  assert.ok(spots[0].code.startsWith('NS-'));
  const add = await biz.post(`/api/biz/${bid}/items`, { spotId: spots[0].id, month: 3, title: '<script>x</script>新企画', description: '', isLimited: true });
  assert.equal(add.status, 201);
  // 他の事業者のスポットには登録できない
  const other = seed.spots.find((s) => s.businessId !== bid);
  assert.equal((await biz.post(`/api/biz/${bid}/items`, { spotId: other.id, month: 3, title: 'x' })).status, 400);
  assert.equal((await biz.post(`/api/biz/${bid}/items`, { spotId: spots[0].id, month: 3, title: '' })).status, 400);
  const user = await registerUser(app.base, 'bizview@example.com');
  const items = (await user.get('/api/seasonal?month=3')).body.items;
  const mine = items.find((i) => i.id === add.body.id);
  assert.equal(mine.title, '<script>x</script>新企画'); // 保存はそのまま、表示側で textContent を使う
  assert.equal(mine.isLimited, true);
  assert.equal((await biz.del(`/api/biz/${bid}/items/${add.body.id}`)).status, 200);
  assert.equal((await biz.get('/api/biz/9999/items')).status, 404);
});

test('存在しない API は 404、未ログインのスポット一覧は 401', async () => {
  const c = client(app.base);
  assert.equal((await c.get('/api/nothing')).status, 404);
  assert.equal((await c.get('/api/spots')).status, 401);
  assert.equal((await c.get('/api/spots/abc')).status, 401);
});
