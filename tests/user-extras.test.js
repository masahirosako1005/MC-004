'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, registerUser, seed } = require('./helpers');

const spot1 = seed.spots.find((s) => s.businessId === 1);
const spot2 = seed.spots.find((s) => s.businessId === 2);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let app;
test.before(async () => { app = await startApp(); }); // 現在 = 2026-04-10
test.after(async () => { await app.close(); });

async function visit(u, code, date) {
  await u.put('/api/me/demo-date', { date });
  const r = await u.post('/api/checkin', { code, method: 'demo' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('四季コンプリート：同じスポットに4季節来訪すると1回だけ称号と特典', async () => {
  const u = await registerUser(app.base, 'ex-season@example.com');
  for (const d of ['2026-01-05', '2026-04-05', '2026-07-05']) {
    const r = await visit(u, spot1.code, d);
    assert.equal(r.seasonComplete, false);
  }
  const fourth = await visit(u, spot1.code, '2026-10-05');
  assert.equal(fourth.seasonComplete, true);
  assert.ok(fourth.rewards.some((r) => r.kind === 'season' && r.title.includes('四季を知る人')));
  const again = await visit(u, spot1.code, '2026-12-05');
  assert.ok(!again.rewards.some((r) => r.kind === 'season'), '2 回目はなし');
  const sp = (await u.get(`/api/spots/${spot1.id}`)).body;
  assert.deepEqual(sp.seasons, ['春', '夏', '秋', '冬']);
});

test('特典の有効期限と確認番号：期限切れは使えず、番号はいつも同じ', async () => {
  const u = await registerUser(app.base, 'ex-expire@example.com');
  const r = await visit(u, spot2.code, '2026-04-05');
  const id = r.rewards[0].id;
  let pp = (await u.get('/api/passport')).body;
  const rw = pp.rewards.find((x) => x.id === id);
  assert.equal(rw.expiresAt, '2026-07-31'); // 4 月の 3 か月後の月末
  assert.match(rw.code, /^[A-Z2-9]{6}$/);
  assert.equal(rw.expired, false);
  await u.put('/api/me/demo-date', { date: '2026-08-01' });
  pp = (await u.get('/api/passport')).body;
  assert.equal(pp.rewards.find((x) => x.id === id).expired, true);
  assert.equal(pp.rewards.find((x) => x.id === id).code, rw.code);
  assert.equal((await u.post(`/api/rewards/${id}/use`)).status, 409);
});

test('次の一歩：あと1回で段階アップ・あと1か所でルート制覇・開催中の保存イベント・期限の近い特典', async () => {
  const u = await registerUser(app.base, 'ex-next@example.com');
  const route = seed.routes[0];
  const codes = route.spotIds.map((id) => seed.spots.find((s) => s.id === id).code);
  await visit(u, codes[0], '2026-05-02');
  await visit(u, codes[0], '2026-05-03'); // 通算 2 回 → あと 1 回で「つぼみ」
  await visit(u, codes[1], '2026-05-04'); // ルートはあと 1 か所
  const item = (await u.get('/api/seasonal?month=5')).body.items[0];
  await u.post('/api/wishes', { itemId: item.id });
  await u.put('/api/me/demo-date', { date: '2026-05-20' });
  const steps = (await u.get('/api/next-steps')).body;
  const titles = steps.map((s) => s.title).join('\n');
  assert.match(titles, /あと 1 回で「つぼみ」/);
  assert.match(titles, /今月あと 1 か所でひとめぐり/);
  assert.match(titles, /開催中/);
  assert.ok(steps.length <= 5);
  assert.ok(steps.every((s) => s.link.startsWith('#/')));
  // 5 月に獲得した特典の期限は 8/31。8/20 なら 11 日前
  await u.put('/api/me/demo-date', { date: '2026-08-20' });
  assert.match((await u.get('/api/next-steps')).body.map((s) => s.title).join('\n'), /期限が近い特典/);
});

test('フォロー：新着が次の一歩に出る。フォロー中の人へのお知らせが届き、事業者はフォロー数を見られる', async () => {
  const biz = client(app.base);
  const u = await registerUser(app.base, 'ex-follow@example.com');
  const other = await registerUser(app.base, 'ex-nofollow@example.com');
  assert.equal((await u.post(`/api/spots/${spot1.id}/follow`)).status, 200);
  assert.equal((await u.get(`/api/spots/${spot1.id}`)).body.following, true);
  // 新しいイベント（作成日時は実際の今。実効日付も今に戻す）
  await u.put('/api/me/demo-date', { date: null });
  await biz.post('/api/biz/1/items', { spotId: spot1.id, month: 6, title: 'フォロワー向け新企画' });
  const steps = (await u.get('/api/next-steps')).body.map((s) => s.title).join('\n');
  assert.match(steps, /新しいイベント/);

  const t = (await biz.get('/api/biz/1/notice-targets')).body;
  assert.ok(t.followers >= 1);
  const n = await biz.post('/api/biz/1/notices', { target: 'followers', message: 'フォローありがとう' });
  assert.equal(n.status, 201);
  assert.ok((await u.get('/api/notices')).body.some((x) => x.message === 'フォローありがとう'));
  assert.ok(!(await other.get('/api/notices')).body.some((x) => x.message === 'フォローありがとう'));
  const d = (await biz.get('/api/biz/1/dashboard')).body;
  assert.ok(d.voice.followers >= 1);

  // 解除すると届かない
  await u.del(`/api/spots/${spot1.id}/follow`);
  assert.ok(!(await u.get('/api/notices')).body.some((x) => x.message === 'フォローありがとう'));
});

test('ひとこと：また来たい度と感想を保存し、事業者には名前なしで集計を表示', async () => {
  const biz = client(app.base);
  const a = await registerUser(app.base, 'ex-fb-a@example.com');
  const b = await registerUser(app.base, 'ex-fb-b@example.com');
  const va = (await visit(a, spot1.code, '2026-03-03')).visitId;
  const vb = (await visit(b, spot1.code, '2026-03-04')).visitId;
  assert.equal((await a.put(`/api/visits/${va}/feedback`, { rating: 5, comment: '夜の演奏が最高でした' })).status, 200);
  assert.equal((await b.put(`/api/visits/${vb}/feedback`, { rating: 3 })).status, 200);
  assert.equal((await a.put(`/api/visits/${va}/feedback`, { rating: 4, comment: 'また来ます' })).status, 200); // 上書き
  assert.equal((await a.put(`/api/visits/${va}/feedback`, { rating: 0 })).status, 400);
  assert.equal((await a.put(`/api/visits/${va}/feedback`, { rating: 3, comment: 'あ'.repeat(101) })).status, 400);
  assert.equal((await b.put(`/api/visits/${va}/feedback`, { rating: 1 })).status, 404); // 他人の来訪
  const d = (await biz.get('/api/biz/1/dashboard?from=2026-01&to=2026-12')).body;
  assert.equal(d.voice.feedback.count >= 2, true);
  assert.ok(d.voice.feedback.recent.some((f) => f.comment === 'また来ます'));
  const raw = JSON.stringify(d.voice);
  assert.ok(!raw.includes('@') && !raw.includes('テスト'), '名前やメールを含まない');
});

test('思い出アルバム：メモと写真は本人だけ。物語に表示', async () => {
  const a = await registerUser(app.base, 'ex-memo-a@example.com');
  const b = await registerUser(app.base, 'ex-memo-b@example.com');
  const vid = (await visit(a, spot2.code, '2026-02-14')).visitId;
  assert.equal((await a.put(`/api/visits/${vid}/memory`, { memo: '潮風が気持ちよかった' })).status, 200);
  assert.equal((await a.post(`/api/visits/${vid}/photo`, { data: PNG })).status, 201);
  const img = await fetch(`${app.base}/api/visits/${vid}/photo`, { headers: { cookie: '' } });
  assert.equal(img.status, 401); // 未ログイン
  assert.equal((await b.get(`/api/visits/${vid}/photo`)).status, 404); // 他人
  const mine = await a.get(`/api/visits/${vid}/photo`);
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get('content-type'), 'image/png');
  const story = (await a.get('/api/story')).body;
  const v = story.visits.find((x) => x.id === vid);
  assert.equal(v.memo, '潮風が気持ちよかった');
  assert.equal(v.hasPhoto, true);
  assert.equal((await a.put(`/api/visits/${vid}/memory`, { memo: 'あ'.repeat(201) })).status, 400);
  assert.equal((await a.post(`/api/visits/${vid}/photo`, { data: 'data:image/png;base64,PHNjcmlwdD4=' })).status, 400);
  assert.equal((await a.del(`/api/visits/${vid}/photo`)).status, 200);
  assert.equal((await a.get(`/api/visits/${vid}/photo`)).status, 404);
});

test('年間ふりかえり・マップ・お知らせの既読', async () => {
  const biz = client(app.base);
  const u = await registerUser(app.base, 'ex-review@example.com');
  await visit(u, spot1.code, '2026-01-10');
  await visit(u, spot1.code, '2026-05-10');
  await visit(u, spot2.code, '2026-05-11');
  const r = (await u.get('/api/review?year=2026')).body;
  assert.equal(r.visits, 3);
  assert.equal(r.spots, 2);
  assert.equal(r.favorite.name, spot1.name);
  assert.deepEqual(r.seasons, ['春', '冬']);
  assert.equal(r.activeMonths, 2);
  assert.ok(r.years.includes(2026));

  const m = (await u.get('/api/map')).body;
  assert.equal(m.spots.length, seed.spots.length);
  assert.ok(m.spots.every((s) => s.x >= 0 && s.x <= 100 && s.y >= 0 && s.y <= 100));
  assert.ok(m.routes.length >= 1 && m.routes[0].spotIds.length >= 2);

  // 既読
  const item = (await biz.get('/api/biz/1/items')).body[0];
  await u.post('/api/wishes', { itemId: item.id });
  await u.put('/api/me/demo-date', { date: null });
  await biz.post('/api/biz/1/notices', { target: 'savers', itemId: item.id, message: '既読テスト' });
  const before = (await u.get('/api/me')).body.unreadNotices;
  const all = (await u.get('/api/notices/all')).body;
  const n = all.find((x) => x.message === '既読テスト');
  assert.equal(n.read, false);
  await u.post('/api/notices/read', { ids: [n.id] });
  assert.equal((await u.get('/api/notices/all')).body.find((x) => x.id === n.id).read, true);
  assert.equal((await u.get('/api/me')).body.unreadNotices, before - 1);
});
