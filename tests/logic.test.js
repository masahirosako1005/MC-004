'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stampStage, appRank, validateLevels } = require('../src/logic/levels');
const { todayJst, isValidDate, effectiveDate } = require('../src/logic/dates');
const { parseCsvLine } = require('../scripts/make-seed');
const { LEVELS } = require('./helpers');

test('スタンプ段階：1・2・3・5・10 回で 1〜5 段階', () => {
  const exp = { 0: 0, 1: 1, 2: 2, 3: 3, 4: 3, 5: 4, 9: 4, 10: 5, 30: 5 };
  for (const [n, s] of Object.entries(exp)) assert.equal(stampStage(Number(n), LEVELS), s, `visits=${n}`);
});

test('アプリ段階：ルート完了合計で決まる', () => {
  assert.equal(appRank(0, LEVELS), 0);
  assert.equal(appRank(1, LEVELS), 1);
  assert.equal(appRank(4, LEVELS), 3);
  assert.equal(appRank(10, LEVELS), 5);
});

test('段階の回数を変えると結果も変わる（可変）', () => {
  const custom = validateLevels({
    stampStages: [{ visits: 2, name: 'a' }, { visits: 4, name: 'b' }],
    appRanks: [{ completions: 3, name: 'x' }],
  });
  assert.equal(stampStage(1, custom), 0);
  assert.equal(stampStage(4, custom), 2);
  assert.equal(appRank(2, custom), 0);
});

test('設定ファイルの検証：昇順でない・正の整数でない・名前なしはエラー', () => {
  const ok = { completions: 1, name: 'x' };
  assert.throws(() => validateLevels({ stampStages: [{ visits: 2, name: 'a' }, { visits: 2, name: 'b' }], appRanks: [ok] }));
  assert.throws(() => validateLevels({ stampStages: [{ visits: 0, name: 'a' }], appRanks: [ok] }));
  assert.throws(() => validateLevels({ stampStages: [{ visits: 1.5, name: 'a' }], appRanks: [ok] }));
  assert.throws(() => validateLevels({ stampStages: [{ visits: 1, name: '' }], appRanks: [ok] }));
  assert.throws(() => validateLevels({ stampStages: [], appRanks: [ok] }));
});

test('実際の設定ファイルが検証を通る', () => {
  const { loadLevels } = require('../src/logic/levels');
  const cfg = loadLevels(require('path').join(__dirname, '..', 'config', 'levels.json'));
  assert.equal(cfg.stampStages.length, 5);
  assert.equal(cfg.appRanks.length, 5);
});

test('日付：日本時間で今日、実在しない日付は不正', () => {
  assert.equal(todayJst(new Date('2026-03-31T15:30:00Z')), '2026-04-01');
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('2026-4-1'), false);
  assert.equal(effectiveDate({ demo_date: '2026-10-05' }), '2026-10-05');
  assert.equal(effectiveDate({ demo_date: null }, new Date('2026-04-10T00:00:00Z')), '2026-04-10');
});

test('CSV の 1 行を引用符を考慮して分割できる', () => {
  assert.deepEqual(parseCsvLine('a,"b,c","d""e"'), ['a', 'b,c', 'd"e']);
});
