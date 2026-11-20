'use strict';
// 発表資料（public/presentation/）のテスト：アプリと同じサーバーから、アプリのセキュリティ設定のまま開けること（設計書 24 章）
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');

const SLIDE_COUNT = 13;
const SCENE_COUNT = 7;

let app;
let html;
test.before(async () => {
  app = await startApp();
  html = await (await fetch(`${app.base}/presentation/index.html`)).text();
});
test.after(async () => { await app.close(); });

test('発表資料：本体と、読み込むファイルがすべて配信される', async () => {
  const files = ['/presentation/index.html', '/presentation/deck.css', '/presentation/deck.js', '/presentation/scenery.svg', '/presentation/lighthouse.svg', '/presentation/tanoraku-ai.png'];
  for (const f of files) {
    const r = await fetch(app.base + f);
    assert.equal(r.status, 200, f);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/, `${f} にも CSP が付く`);
  }
});

test('発表資料：CSP に止められる書き方（インラインのスクリプト・スタイル、外部の読み込み）をしていない', () => {
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'インラインのスクリプトがない');
  assert.doesNotMatch(html, /<style[\s>]/i, 'style 要素がない');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'style 属性がない');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'onclick などの属性がない');
  assert.doesNotMatch(html, /(src|href)\s*=\s*["'](https?:)?\/\//i, '外部のサーバーから読み込まない');
});

test('発表資料：スライドの枚数と場面の番号が、時計の設定と合っている', () => {
  const scenes = [...html.matchAll(/<section class="slide[^"]*" data-scene="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(scenes.length, SLIDE_COUNT);
  assert.deepEqual([...new Set(scenes)], Array.from({ length: SCENE_COUNT }, (_, i) => i), '場面は 0 から順に並ぶ');
});

test('発表資料：アプリの埋め込みは、同じサーバーの画面だけを指している', () => {
  const frames = [...html.matchAll(/<iframe[^>]*\ssrc="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(frames, ['/', '/#/business']);
});
