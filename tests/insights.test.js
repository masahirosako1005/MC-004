'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, registerUser, seed } = require('./helpers');

const spot1 = seed.spots.find((s) => s.businessId === 1);
const spot2 = seed.spots.find((s) => s.businessId === 2);
const item = seed.seasonalItems.find((i) => i.spotId === spot1.id && i.month === 1);

let app;
test.before(async () => { app = await startApp(); }); // 現在 = 2026-04-10
test.after(async () => { await app.close(); });

async function visit(u, code, date) {
  await u.put('/api/me/demo-date', { date });
  const r = await u.post('/api/checkin', { code, method: 'demo' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('分析：ファネル・あと1回・しばらく来ていない人・前年比・併訪・地域比較', async () => {
  const biz = client(app.base);
  const target = (await biz.get('/api/biz/1/items')).body.find((i) => i.title === item.title);
  const A = await registerUser(app.base, 'in-a@example.com');
  const B = await registerUser(app.base, 'in-b@example.com');
  await A.post('/api/wishes', { itemId: target.id });
  const a1 = await visit(A, spot1.code, '2026-01-05'); // 誘致
  await A.post(`/api/rewards/${a1.rewards[0].id}/use`); // 特典を使用
  await visit(A, spot2.code, '2026-01-10'); // 同じ月に別のスポット（併訪）
  await visit(A, spot1.code, '2026-02-03'); // その後の月にも再訪
  await visit(B, spot1.code, '2025-01-07'); // 前年
  await visit(B, spot1.code, '2025-01-20'); // 2 回来て、それきり

  const d = (await biz.get('/api/biz/1/dashboard')).body;
  const ins = d.insights;
  assert.ok(ins, 'insights を含む');

  // ファネル（対象イベント）
  const f = ins.funnel.find((x) => x.id === target.id);
  assert.deepEqual({ saves: f.saves, attracted: f.attracted, used: f.used, revisit: f.revisit }, { saves: 1, attracted: 1, used: 1, revisit: 1 });

  // あと 1 回で「つぼみ」（通算 3 回）：A も B も通算 2 回
  assert.equal(ins.nearNext.find((n) => n.stage === 3).people, 2);

  // しばらく来ていない常連：B（最後の来訪 2025-01-20）
  assert.equal(ins.dormant.people, 1);

  // 前年比：今期 2 回（A）、前年同期 2 回（B）
  assert.equal(ins.yoy.total, 2);
  assert.equal(ins.yoy.prevTotal, 2);
  assert.equal(ins.yoy.changeRate, 0);

  // 併訪：期間内の来訪者 A のうち 100% が同じ月に spot2 へ
  assert.equal(ins.coVisits.visitors, 1);
  assert.deepEqual(ins.coVisits.spots[0], { id: spot2.id, name: spot2.name, people: 1, rate: 100 });

  // ヒートマップの合計＝期間内の来訪数
  assert.equal(ins.heatmap.flat().reduce((a, b) => a + b, 0), d.summary.visits);

  // 予約状況：今月（2026-04）から 6 か月
  assert.deepEqual(ins.forecast.map((x) => x.month), ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']);

  // 地域比較・カレンダー・カード
  for (const k of ['repeatRate', 'attractionRate', 'rewardUseRate']) {
    assert.equal(typeof ins.regional.biz[k], 'number');
    assert.equal(typeof ins.regional.region[k], 'number');
  }
  assert.equal(ins.calendar.length, 12);
  assert.equal(ins.calendar.find((c) => c.month === 1).events >= 1, true);
  assert.ok(Array.isArray(ins.cards) && ins.cards.length <= 6);

  // 個人が分かる情報を返さない
  const raw = JSON.stringify(ins);
  assert.ok(!raw.includes('@') && !raw.includes('テスト'));
});

test('保存した人へのお知らせ：保存中の人だけに届き、検証も行う', async () => {
  const biz = client(app.base);
  const target = (await biz.get('/api/biz/1/items')).body.find((i) => i.title === item.title);
  const saver = await registerUser(app.base, 'nt-saver@example.com');
  const other = await registerUser(app.base, 'nt-other@example.com');
  await saver.post('/api/wishes', { itemId: target.id });

  const r = await biz.post('/api/biz/1/notices', { itemId: target.id, message: '今年は開催日を延長します' });
  assert.equal(r.status, 201);
  assert.ok(r.body.recipients >= 1);

  const mine = (await saver.get('/api/notices')).body;
  assert.equal(mine[0].message, '今年は開催日を延長します');
  assert.equal(mine[0].title, item.title);
  assert.equal((await other.get('/api/notices')).body.length, 0);

  // かなえた（達成）にすると届かない
  const w = (await saver.get('/api/wishes')).body.find((x) => x.itemId === target.id);
  await saver.patch(`/api/wishes/${w.id}`, { done: true });
  assert.equal((await saver.get('/api/notices')).body.length, 0);

  // 送信履歴
  const hist = (await biz.get('/api/biz/1/notices')).body;
  assert.equal(hist[0].message, '今年は開催日を延長します');

  // 検証：空・長すぎる・他の事業者のイベント・未ログインの取得
  assert.equal((await biz.post('/api/biz/1/notices', { itemId: target.id, message: '' })).status, 400);
  assert.equal((await biz.post('/api/biz/1/notices', { itemId: target.id, message: 'あ'.repeat(101) })).status, 400);
  assert.equal((await biz.post('/api/biz/2/notices', { itemId: target.id, message: 'x' })).status, 400);
  assert.equal((await client(app.base).get('/api/notices')).status, 401);
});
