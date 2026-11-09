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

const base = (over = {}) => ({ spotId: spot1.id, month: 5, title: '新緑の特別演奏会', description: '説明', ...over });

test('発信：開催日時・カテゴリ・特典つきで登録、開始日の月がイベントの月になる', async () => {
  const biz = client(app.base);
  const r = await biz.post('/api/biz/1/items', base({
    month: 1, startDate: '2026-04-20', endDate: '2026-04-25', startTime: '17:00', endTime: '20:00', category: '文化', eventCoupon: 'ドリンク1杯無料',
  }));
  assert.equal(r.status, 201);
  const items = (await biz.get('/api/biz/1/items')).body;
  const it = items.find((i) => i.id === r.body.id);
  assert.equal(it.month, 4);
  assert.equal(it.category, '文化');
  assert.equal(it.status.key, 'upcoming'); // 4/10 から見て 10 日後
  assert.equal(it.status.label, 'あと10日で開始');

  const u = await registerUser(app.base, 'post-a@example.com');
  const all = (await u.get('/api/seasonal?month=4')).body;
  assert.ok(all.categories.includes('文化'));
  const mine = all.items.find((i) => i.id === r.body.id);
  assert.equal(mine.startTime, '17:00');
  assert.equal(mine.eventCoupon, 'ドリンク1杯無料');
  // カテゴリで絞り込み
  const food = (await u.get(`/api/seasonal?month=4&category=${encodeURIComponent('食')}`)).body.items;
  assert.ok(!food.some((i) => i.id === r.body.id));
  assert.equal((await u.get(`/api/seasonal?month=4&category=${encodeURIComponent('不明')}`)).status, 400);
});

test('発信：入力値の検証', async () => {
  const biz = client(app.base);
  const bad = async (over) => (await biz.post('/api/biz/1/items', base(over))).status;
  assert.equal(await bad({ startDate: '2026-05-10', endDate: '2026-05-01' }), 400);
  assert.equal(await bad({ endDate: '2026-05-01' }), 400);
  assert.equal(await bad({ startDate: '2026-05-01', endDate: '2026-09-30' }), 400); // 3 か月超
  assert.equal(await bad({ startTime: '25:00' }), 400);
  assert.equal(await bad({ endTime: '18:00' }), 400);
  assert.equal(await bad({ startTime: '18:00', endTime: '17:00' }), 400);
  assert.equal(await bad({ category: 'なし' }), 400);
  assert.equal(await bad({ eventCoupon: 'あ'.repeat(51) }), 400);
  assert.equal(await bad({ partnerSpotId: spot1.id }), 400); // 自店は連携先にできない
  assert.equal(await bad({ spotId: spot2.id }), 400); // 他店のスポットには発信できない
});

test('編集：内容を変えても保存数などの実績は引き継ぐ。他の事業者は編集できない', async () => {
  const biz = client(app.base);
  const id = (await biz.post('/api/biz/1/items', base({ month: 6, title: '編集前' }))).body.id;
  const u = await registerUser(app.base, 'post-edit@example.com');
  await u.post('/api/wishes', { itemId: id });
  assert.equal((await biz.put(`/api/biz/1/items/${id}`, base({ month: 6, title: '編集後', category: '食' }))).status, 200);
  const it = (await biz.get('/api/biz/1/items')).body.find((i) => i.id === id);
  assert.equal(it.title, '編集後');
  assert.equal(it.saves, 1);
  assert.equal((await biz.put(`/api/biz/2/items/${id}`, base({ spotId: spot2.id }))).status, 404);
});

test('イベント限定の特典：対象期間の来訪で 1 回だけ、期間外はなし', async () => {
  const biz = client(app.base);
  const id = (await biz.post('/api/biz/1/items', base({ startDate: '2026-07-10', endDate: '2026-07-12', eventCoupon: '記念しおり' }))).body.id;
  const u = await registerUser(app.base, 'post-coupon@example.com');
  const go = async (date) => {
    await u.put('/api/me/demo-date', { date });
    return (await u.post('/api/checkin', { code: spot1.code, method: 'demo' })).body;
  };
  const outside = await go('2026-07-09');
  assert.ok(!outside.rewards.some((r) => r.kind === 'event'));
  const inside = await go('2026-07-10');
  const ev = inside.rewards.find((r) => r.kind === 'event');
  assert.ok(ev, 'イベント特典を獲得');
  assert.equal(ev.coupon, '記念しおり');
  const again = await go('2026-07-11');
  assert.ok(!again.rewards.some((r) => r.kind === 'event'), '同じ月は 1 回だけ');
  const pp = (await u.get('/api/passport')).body;
  assert.equal(pp.rewards.filter((r) => r.kind === 'event').length, 1);
  void id;
});

test('写真：PNG を登録して配信、形式・大きさ・ファイル名を検証、削除できる', async () => {
  const biz = client(app.base);
  const id = (await biz.post('/api/biz/1/items', base({ title: '写真つき' }))).body.id;
  const r = await biz.post(`/api/biz/1/items/${id}/image`, { data: PNG });
  assert.equal(r.status, 201);
  assert.match(r.body.image, /^\/uploads\/item-\d+-[0-9a-f]{12}\.png$/);
  const img = await fetch(app.base + r.body.image);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  // 中身が画像でない
  const fake = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
  assert.equal((await biz.post(`/api/biz/1/items/${id}/image`, { data: fake })).status, 400);
  // 形式の宣言がない・SVG
  assert.equal((await biz.post(`/api/biz/1/items/${id}/image`, { data: 'hello' })).status, 400);
  assert.equal((await biz.post(`/api/biz/1/items/${id}/image`, { data: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 400);
  // 1MB 超
  const big = Buffer.alloc(1024 * 1024 + 10); big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  assert.equal((await biz.post(`/api/biz/1/items/${id}/image`, { data: `data:image/jpeg;base64,${big.toString('base64')}` })).status, 400);
  // 決まった形以外のファイル名・フォルダの外は配信しない
  assert.equal((await fetch(`${app.base}/uploads/..%2f..%2fserver.js`)).status, 404);
  assert.equal((await fetch(`${app.base}/uploads/evil.png`)).status, 404);
  // 削除
  assert.equal((await biz.del(`/api/biz/1/items/${id}/image`)).status, 200);
  assert.equal((await fetch(app.base + r.body.image)).status, 404);
});

test('アドバイス：月を指定すると参考情報を返す', async () => {
  const biz = client(app.base);
  const r = await biz.get('/api/biz/1/advice?month=1');
  assert.equal(r.status, 200);
  for (const k of ['lastYear', 'twoYearsAgo', 'monthlyAverage', 'regionEvents', 'ownEvents', 'saving']) assert.ok(k in r.body, k);
  assert.equal(r.body.lastYear.month, '2026-01');
  assert.equal((await biz.get('/api/biz/1/advice?month=13')).status, 400);
});

test('お知らせ：対象（常連）・予約送信・取り消し・前月の自動送信', async () => {
  const biz = client(app.base);
  // しばらく来ていない常連をつくる
  const u = await registerUser(app.base, 'post-dormant@example.com');
  for (const d of ['2025-06-01', '2025-06-02']) {
    await u.put('/api/me/demo-date', { date: d });
    await u.post('/api/checkin', { code: spot1.code, method: 'demo' });
  }
  const t = (await biz.get('/api/biz/1/notice-targets')).body;
  assert.ok(t.dormant >= 1);
  const now = await biz.post('/api/biz/1/notices', { target: 'dormant', message: 'おかえりなさい企画を始めます', schedule: 'now' });
  assert.equal(now.status, 201);
  assert.ok(now.body.recipients >= 1);
  assert.ok((await u.get('/api/notices')).body.some((n) => n.message === 'おかえりなさい企画を始めます'));
  // 常連でない人には届かない
  const other = await registerUser(app.base, 'post-other@example.com');
  assert.ok(!(await other.get('/api/notices')).body.some((n) => n.message === 'おかえりなさい企画を始めます'));

  // 予約：まだ届かず、取り消せる
  const at = await biz.post('/api/biz/1/notices', { target: 'dormant', message: '予約のお知らせ', schedule: 'at', sendAt: '2026-05-01T09:00' });
  assert.equal(at.status, 201);
  assert.equal(at.body.scheduled, true);
  assert.ok(!(await u.get('/api/notices')).body.some((n) => n.message === '予約のお知らせ'));
  const list = (await biz.get('/api/biz/1/notices')).body;
  assert.equal(list.find((n) => n.id === at.body.id).scheduled, true);
  assert.equal((await biz.del(`/api/biz/1/notices/${at.body.id}`)).status, 200);
  assert.equal((await biz.del(`/api/biz/1/notices/${now.body.id}`)).status, 409); // 送信済みは取り消せない

  // 前月の自動送信：1 月のイベント → 次の 1 月（2027-01）の前月 1 日 9:00
  const item1 = (await biz.get('/api/biz/1/items')).body.find((i) => i.month === 1);
  const pre = await biz.post('/api/biz/1/notices', { target: 'savers', itemId: item1.id, message: '来月開催です', schedule: 'premonth' });
  assert.equal(pre.status, 201);
  assert.equal(pre.body.sendAt, new Date('2026-12-01T09:00:00+09:00').toISOString());

  // 検証
  assert.equal((await biz.post('/api/biz/1/notices', { target: 'all', message: 'x' })).status, 400);
  assert.equal((await biz.post('/api/biz/1/notices', { target: 'savers', message: 'x' })).status, 400); // イベントなし
  assert.equal((await biz.post('/api/biz/1/notices', { target: 'near', message: 'x', schedule: 'at', sendAt: '2026-01-01T09:00' })).status, 400); // 過去
  assert.equal((await biz.post('/api/biz/1/notices', { target: 'near', message: 'x', schedule: 'premonth' })).status, 400); // イベントなし
});

test('連携イベント：承認されるまで利用者に連携先は出ず、承認後は両方のスポットに表示', async () => {
  const biz1 = client(app.base);
  const biz2 = client(app.base);
  const id = (await biz1.post('/api/biz/1/items', base({ month: 8, title: '連携の夕べ', partnerSpotId: spot2.id }))).body.id;
  const u = await registerUser(app.base, 'post-partner@example.com');
  const before = (await u.get('/api/seasonal?month=8')).body.items.find((i) => i.id === id);
  assert.equal(before.partner, null);
  const req = (await biz2.get('/api/biz/2/partner-requests')).body.find((i) => i.id === id);
  assert.equal(req.partnerStatus, 'pending');
  assert.equal((await biz2.post(`/api/biz/3/partner-requests/${id}`, { approve: true })).status, 404); // 関係ない事業者
  assert.equal((await biz2.post(`/api/biz/2/partner-requests/${id}`, { approve: true })).status, 200);
  const after = (await u.get('/api/seasonal?month=8')).body.items.find((i) => i.id === id);
  assert.equal(after.partner.spotId, spot2.id);
  const spotPage = (await u.get(`/api/spots/${spot2.id}`)).body;
  assert.ok(spotPage.items.some((i) => i.id === id), '連携先のスポットにも表示');
  // 連携先を変えると再び承認待ち
  const spot3 = seed.spots.find((s) => s.businessId === 3);
  await biz1.put(`/api/biz/1/items/${id}`, base({ month: 8, title: '連携の夕べ', partnerSpotId: spot3.id }));
  assert.equal((await biz1.get('/api/biz/1/items')).body.find((i) => i.id === id).partner.status, 'pending');
});
