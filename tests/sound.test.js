'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/sound.js');
const base = { visits: 2, stageUp: false, seasonComplete: false, completedRoutes: [], rewards: [], rankUp: false };

test('効果音：すべての音の定義が正しい（高さ・長さ・大きさ）', async () => {
  const { SOUNDS, duration } = await load();
  const names = ['first', 'welcome', 'stageUp', 'reward', 'route', 'season', 'rank', 'scan', 'save', 'memory', 'used', 'error'];
  assert.deepEqual(Object.keys(SOUNDS).sort(), names.sort());
  for (const [name, notes] of Object.entries(SOUNDS)) {
    assert.ok(notes.length > 0, name);
    for (const n of notes) {
      assert.ok(n.f > 0 && n.t >= 0 && n.d > 0 && n.g > 0 && n.g <= 1, name);
      assert.ok(['sine', 'triangle', 'square'].includes(n.type), name);
    }
    assert.ok(duration(name) <= 1.3, `${name} は短い音にする`);
  }
});

test('効果音：来訪の結果に合わせて鳴らす音を選ぶ', async () => {
  const { celebrationSounds } = await load();
  assert.deepEqual(celebrationSounds({ ...base, visits: 1, stageUp: true }), ['first']);
  assert.deepEqual(celebrationSounds(base), ['welcome']);
  assert.deepEqual(celebrationSounds({ ...base, stageUp: true }), ['stageUp']);
  assert.deepEqual(
    celebrationSounds({ ...base, stageUp: true, seasonComplete: true, completedRoutes: [{ name: 'a' }], rewards: [{}], rankUp: true }),
    ['stageUp', 'season', 'route', 'reward', 'rank']);
});

test('効果音：続けて鳴らすときは重ならない', async () => {
  const { schedule, duration } = await load();
  const plan = schedule(['stageUp', 'route', 'reward']);
  assert.equal(plan[0].at, 0);
  for (let i = 1; i < plan.length; i++) assert.ok(plan[i].at >= plan[i - 1].at + duration(plan[i - 1].name));
});

test('効果音：最初はオフで、音が出せない環境でも止まらない', async () => {
  const { sound } = await load();
  assert.equal(sound.enabled, false);
  assert.doesNotThrow(() => sound.play('first'));
});
