'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, client, registerUser, seed } = require('./helpers');
const { openDb, seedIfEmpty, importActivityIfMissing } = require('../src/db');
const { verifyPassword } = require('../src/auth');
const { resolvePeriod } = require('../src/logic/analytics');

const spot1 = seed.spots.find((s) => s.businessId === 1);
const item = seed.seasonalItems.find((i) => i.spotId === spot1.id && i.month === 1);

test('期間：省略時は直近12か月、不正な期間は 400', () => {
  const p = resolvePeriod('', '', new Date('2026-04-10T03:00:00Z'));
  assert.equal(p.from, '2025-05');
  assert.equal(p.to, '2026-04');
  assert.equal(p.months.length, 12);
  assert.throws(() => resolvePeriod('2026-05', '2026-04', new Date()), /開始月/);
  assert.throws(() => resolvePeriod('2023-01', '2026-04', new Date()), /36/);
  assert.throws(() => resolvePeriod('2026-13', '2026-04', new Date()), /形式/);
});

test('実績とダッシュボード：訪問数・誘致数・再訪率などの定義どおりに集計', async () => {
  const app = await startApp();
  try {
    const biz = client(app.base);
    const items = (await biz.get('/api/biz/1/items')).body;
    const target = items.find((i) => i.title === item.title);
    assert.ok(target, 'イベントが見つかること');

    const A = await registerUser(app.base, 'an-a@example.com');
    const B = await registerUser(app.base, 'an-b@example.com');
    const C = await registerUser(app.base, 'an-c@example.com');
    await A.post('/api/wishes', { itemId: target.id });
    await C.post('/api/wishes', { itemId: target.id });
    const visit = async (u, date) => {
      await u.put('/api/me/demo-date', { date });
      const r = await u.post('/api/checkin', { code: spot1.code, method: 'demo' });
      assert.equal(r.status, 201);
      return r.body;
    };
    await visit(A, '2026-01-05');
    await visit(A, '2026-01-20');
    await visit(B, '2026-01-07');
    const b2 = await visit(B, '2026-04-03');
    await B.post(`/api/rewards/${b2.rewards[0].id}/use`);

    // F-12：発信中のイベントの実績（全期間）
    const after = (await biz.get('/api/biz/1/items')).body.find((i) => i.id === target.id);
    assert.equal(after.saves, 2); // A と C
    assert.equal(after.visits, 3); // 1月の来訪：A×2 + B×1（4月は数えない）
    assert.equal(after.attracted, 1); // 保存して 1 月に来訪した人数：A のみ（人数で数える）

    // F-13：ダッシュボード
    const d = (await biz.get('/api/biz/1/dashboard?from=2026-01&to=2026-04')).body;
    assert.deepEqual(d.period, { from: '2026-01', to: '2026-04' });
    assert.equal(d.summary.visits, 4);
    assert.equal(d.summary.visitors, 2);
    assert.equal(d.summary.newVisitors, 2);
    assert.equal(d.summary.repeatRate, 100);
    assert.equal(d.summary.firstVisits, 2);
    assert.equal(d.summary.repeatVisits, 2);
    assert.deepEqual(d.monthly.map((m) => m.visits), [3, 0, 0, 1]);
    assert.deepEqual(d.monthly.map((m) => m.visitors), [2, 0, 0, 1]);
    assert.equal(d.weekday.reduce((a, b) => a + b, 0), 4);
    assert.equal(d.hour.reduce((a, b) => a + b, 0), 4);
    assert.equal(d.stages[1].people, 2); // 2 人とも通算 2 回＝「若葉」
    assert.deepEqual(d.attributes.gender, [{ label: '未登録', count: 2 }]);
    assert.equal(d.events.find((e) => e.id === target.id).attracted, 1);
    assert.deepEqual(d.rewards, { issued: 4, used: 1, useRate: 25 });
    assert.ok(Array.isArray(d.routes) && d.routes.length >= 1);

    // 期間を 4 月だけにすると 1 月分は数えない
    const d2 = (await biz.get('/api/biz/1/dashboard?from=2026-04&to=2026-04')).body;
    assert.equal(d2.summary.visits, 1);
    assert.equal(d2.summary.newVisitors, 0); // B の初来訪は 1 月
    assert.equal(d2.events.find((e) => e.id === target.id).visits, 0);

    // 個人が分かる情報を返さない
    const raw = JSON.stringify(d);
    assert.ok(!raw.includes('@'), 'メールアドレスを含まない');
    assert.ok(!raw.includes('テスト'), 'ニックネームを含まない');

    // 入力値検証
    assert.equal((await biz.get('/api/biz/1/dashboard?from=2026-05&to=2026-04')).status, 400);
    assert.equal((await biz.get('/api/biz/1/dashboard?from=x&to=2026-04')).status, 400);
    assert.equal((await biz.get('/api/biz/999/dashboard')).status, 404);
  } finally {
    await app.close();
  }
});

test('属性：3人未満の区分は「その他」にまとめる', () => {
  const db = openDb(':memory:');
  seedIfEmpty(db, seed);
  const ins = db.prepare("INSERT INTO users(email, password_hash, nickname, created_at, gender, age_group, region) VALUES (?, '!', 'x', '2026-01-01', ?, '20代', ?)");
  const regions = ['A地方', 'A地方', 'A地方', 'B地方', 'C地方'];
  regions.forEach((r, i) => {
    const u = ins.run(`attr${i}@example.com`, '女性', r);
    db.prepare("INSERT INTO visits(user_id, spot_id, visit_date, method, created_at) VALUES (?, ?, '2026-03-01', 'qr', '2026-03-01T01:00:00Z')")
      .run(Number(u.lastInsertRowid), spot1.id);
  });
  const { dashboard } = require('../src/logic/analytics');
  const { LEVELS } = require('./helpers');
  const d = dashboard(db, LEVELS, 1, resolvePeriod('2026-03', '2026-03', new Date()));
  assert.deepEqual(d.attributes.region, [{ label: 'A地方', count: 3 }, { label: 'その他', count: 2 }]);
  assert.deepEqual(d.attributes.gender, [{ label: '女性', count: 5 }]);
  // 元から「その他」という値があっても「その他」は 1 つだけ
  const ins2 = db.prepare("INSERT INTO users(email, password_hash, nickname, created_at, gender, region) VALUES (?, '!', 'x', '2026-01-01', 'その他', 'A地方')");
  for (let i = 0; i < 3; i++) {
    const u = ins2.run(`other${i}@example.com`);
    db.prepare("INSERT INTO visits(user_id, spot_id, visit_date, method, created_at) VALUES (?, ?, '2026-03-02', 'qr', '2026-03-02T01:00:00Z')")
      .run(Number(u.lastInsertRowid), spot1.id);
  }
  const d3 = dashboard(db, LEVELS, 1, resolvePeriod('2026-03', '2026-03', new Date()));
  assert.equal(d3.attributes.gender.filter((g) => g.label === 'その他').length, 1);
  assert.deepEqual(d3.attributes.gender, [{ label: '女性', count: 5 }, { label: 'その他', count: 3 }]);
  assert.equal(d.hour[10], 5); // 01:00Z = 日本時間 10 時
});

const DEMO = path.join(__dirname, '..', 'data', 'demo-activity.json');
test('デモ用の架空データ：取り込み後は12か月に来訪が散らばり、再訪・特典・誘致が生まれる', { skip: !fs.existsSync(DEMO) }, () => {
  const { generateImportedRewards } = require('../src/db');
  const { dashboard } = require('../src/logic/analytics');
  const { LEVELS } = require('./helpers');
  const db = openDb(':memory:');
  seedIfEmpty(db, seed);
  importActivityIfMissing(db, JSON.parse(fs.readFileSync(ACTIVITY, 'utf8')));
  assert.equal(importActivityIfMissing(db, JSON.parse(fs.readFileSync(DEMO, 'utf8'))), true);
  assert.equal(importActivityIfMissing(db, JSON.parse(fs.readFileSync(DEMO, 'utf8'))), false);
  const n = generateImportedRewards(db, LEVELS, new Date('2026-11-09T12:00:00Z'));
  assert.ok(n > 0);
  assert.equal(generateImportedRewards(db, LEVELS), 0, '2 回目は何もしない');
  // 使用済みの日時が「今」より未来にならない
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM rewards WHERE used_at > '2026-11-09T12:00:00Z'").get().c, 0);
  // 1 日 1 回の制約が守られている
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM (SELECT 1 FROM visits GROUP BY user_id, spot_id, visit_date HAVING COUNT(*) > 1)').get().c, 0);
  const period = resolvePeriod('2025-12', '2026-11', new Date());
  for (const b of seed.businesses) {
    const d = dashboard(db, LEVELS, b.id, period);
    assert.ok(d.monthly.filter((m) => m.visits > 0).length >= 6, `事業者${b.id}：6 か月以上に来訪がある`);
    assert.ok(d.summary.repeatVisits > 0, `事業者${b.id}：再訪がある`);
    assert.ok(d.rewards.issued > 0, `事業者${b.id}：特典の発行がある`);
  }
  const attracted = seed.businesses.reduce((a, b) => a + dashboard(db, LEVELS, b.id, period).events.reduce((x, e) => x + e.attracted, 0), 0);
  assert.ok(attracted > 0, 'どこかのイベントで誘致がある');
});

const ACTIVITY = path.join(__dirname, '..', 'data', 'sample-activity.json');
test('サンプルデータの取り込み：件数どおり、2 回目は何もしない、取り込んだ利用者はログイン不可', { skip: !fs.existsSync(ACTIVITY) }, () => {
  const activity = JSON.parse(fs.readFileSync(ACTIVITY, 'utf8'));
  const db = openDb(':memory:');
  seedIfEmpty(db, seed);
  assert.equal(importActivityIfMissing(db, activity), true);
  assert.equal(importActivityIfMissing(db, activity), false);
  const users = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_imported = 1').get().c;
  assert.equal(users, activity.users.length);
  const visits = db.prepare('SELECT COUNT(*) AS c FROM visits').get().c;
  assert.ok(visits > 0 && visits <= activity.visits.length); // 同日同スポットは 1 件にまとめる
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM legacy_rewards').get().c, activity.legacyRewards.length);
  const u = db.prepare('SELECT password_hash FROM users WHERE is_imported = 1 LIMIT 1').get();
  assert.equal(verifyPassword('anything', u.password_hash), false);
  // 取り込んだメールアドレスはサンプルのものではなく自動作成のもの
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM users WHERE is_imported = 1 AND email NOT LIKE 'sample-%@example.invalid'").get().c, 0);
  // 全事業者のダッシュボードが計算できる
  const { dashboard } = require('../src/logic/analytics');
  const { LEVELS } = require('./helpers');
  for (const b of seed.businesses) {
    const d = dashboard(db, LEVELS, b.id, resolvePeriod('2025-01', '2026-12', new Date()));
    assert.ok(d.summary.visits >= 0);
  }
});
