'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb, seedIfEmpty, importActivityIfMissing, generateImportedRewards } = require('../src/db');
const { applyDemoExtras } = require('../src/demoExtras');
const { makeIllustration } = require('../src/logic/illustration');
const { nextSteps } = require('../src/logic/userExtras');
const { checkin } = require('../src/logic/progress');
const { appRank } = require('../src/logic/levels');
const { seed, LEVELS, DEMO_PASSWORD } = require('./helpers');

const DATA = path.join(__dirname, '..', 'data');
const has = (f) => fs.existsSync(path.join(DATA, f));

test('イラスト：正しい PNG を作り、1MB 以下', () => {
  const png = makeIllustration('night', 1);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(png.length < 1024 * 1024);
});

test('デモ用の追加データ：一度だけ投入され、デモ利用者に履歴・思い出・お知らせがそろう',
  { skip: !(has('demo-extras.json') && has('sample-activity.json') && has('demo-activity.json')) }, () => {
    const db = openDb(':memory:');
    seedIfEmpty(db, seed, { demoPassword: DEMO_PASSWORD });
    for (const f of ['sample-activity.json', 'demo-activity.json']) importActivityIfMissing(db, JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')));
    const now = new Date('2026-11-09T03:00:00Z');
    generateImportedRewards(db, LEVELS, now);
    const extras = JSON.parse(fs.readFileSync(path.join(DATA, 'demo-extras.json'), 'utf8'));
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-extras-'));
    try {
      const opts = { uploadDir, demoEmail: seed.demoUser.email, now };
      assert.equal(applyDemoExtras(db, LEVELS, extras, opts), true);
      assert.equal(applyDemoExtras(db, LEVELS, extras, opts), false, '2 回目は何もしない');

      const demo = db.prepare('SELECT id, demo_date FROM users WHERE email = ?').get(seed.demoUser.email);
      const q = (sql, ...a) => db.prepare(sql).get(...a);
      assert.equal(q('SELECT COUNT(*) AS c FROM visits WHERE user_id = ?', demo.id).c, extras.demoUser.visits.length);
      assert.ok(appRank(q('SELECT COUNT(*) AS c FROM route_completions WHERE user_id = ?', demo.id).c, LEVELS) >= 3, '常連以上');
      assert.equal(q("SELECT COUNT(*) AS c FROM rewards WHERE user_id = ? AND kind = 'season'", demo.id).c, 1);
      // デモの見せ場：いまは常連（4 周）。今月の残り 1 か所に足あとを残すと、5 周目で名誉町民に上がる
      assert.equal(q('SELECT COUNT(*) AS c FROM route_completions WHERE user_id = ?', demo.id).c, 4);
      assert.equal(appRank(4, LEVELS), 3);
      assert.ok(q('SELECT COUNT(*) AS c FROM visit_memories WHERE user_id = ? AND image IS NOT NULL', demo.id).c >= 1);
      // 写真のファイルが実際に保存されている
      const img = q('SELECT image FROM visit_memories WHERE user_id = ? AND image IS NOT NULL', demo.id).image;
      assert.ok(fs.existsSync(path.join(uploadDir, img)));
      // 次の一歩：今月あと 1 か所でルート制覇・保存したイベントが開催中
      const steps = nextSteps(db, LEVELS, { id: demo.id, demo_date: null }, '2026-11-09').map((s) => s.title).join('\n');
      assert.match(steps, /今月あと 1 か所でひとめぐり/);
      assert.match(steps, /渡り鳥ウォッチング/);
      // 最後に：石畳通りに足あとを残すと、ひとめぐり・スタンプの成長・装いの変化がそろって起きる
      const last = db.prepare("SELECT code FROM spots WHERE name = '灯雲の石畳通り（星綴港）'").get();
      const r = checkin(db, LEVELS, { userId: demo.id, code: last.code, lat: null, lng: null, method: 'demo', date: '2026-11-10' });
      assert.equal(r.completedRoutes.length, 1);
      assert.equal(r.stageUp, true);
      assert.equal(r.rankUp, true);
      assert.equal(r.rankName, '名誉町民');
      // 過去の利用者の声
      assert.ok(q('SELECT COUNT(*) AS c FROM feedback').c > 100);
      assert.ok(q('SELECT COUNT(*) AS c FROM follows').c > 50);
      // イベントの詳細と連携
      assert.equal(q("SELECT partner_status AS s FROM seasonal_items WHERE title = '冬灯りのホットりんご屋台'").s, 'approved');
      assert.ok(q('SELECT COUNT(*) AS c FROM seasonal_items WHERE category IS NOT NULL').c >= 20);
      // お知らせ：予約が 1 件（未来）、送信済みも含まれる
      assert.equal(q('SELECT COUNT(*) AS c FROM biz_notices WHERE send_at > ?', now.toISOString()).c, 1);
      assert.ok(q('SELECT COUNT(*) AS c FROM biz_notices WHERE send_at <= ?', now.toISOString()).c >= 3);
    } finally {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  });
