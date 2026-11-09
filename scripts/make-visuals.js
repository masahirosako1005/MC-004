// 画面用のイラスト（キービジュアル・スポットのサムネイル）を public/img に作る。
// 外部の画像は使わず、src/logic/illustration.js（標準の zlib のみ）で生成する。固定の乱数なので毎回同じ画像になる。
//
// 使い方: node scripts/make-visuals.js
'use strict';
const fs = require('fs');
const path = require('path');
const { makeIllustration } = require('../src/logic/illustration');

const OUT = path.join(__dirname, '..', 'public', 'img');
const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'seed.json'), 'utf8'));

// スポット名に含まれる言葉からイラストの雰囲気を決める（なければ順番に割り当て）
const BY_WORD = [['音楽堂', 'snow'], ['潮見台', 'sea'], ['夜市', 'night'], ['石畳', 'harbor'], ['風車', 'hill'], ['湖', 'lake'], ['灯台', 'dusk']];
const FALLBACK = ['sky', 'sea', 'hill', 'lake', 'dusk', 'harbor', 'night'];

fs.mkdirSync(OUT, { recursive: true });
const HERO = [['hero-1', 'sky'], ['hero-2', 'autumn'], ['hero-3', 'night'], ['hero-4', 'spring']];
for (const [i, [name, theme]] of HERO.entries()) {
  fs.writeFileSync(path.join(OUT, `${name}.png`), makeIllustration(theme, 100 + i, 900, 480));
}
seed.spots.forEach((s, i) => {
  const theme = (BY_WORD.find(([w]) => s.name.includes(w)) || [null, FALLBACK[i % FALLBACK.length]])[1];
  fs.writeFileSync(path.join(OUT, `spot-${s.id}.png`), makeIllustration(theme, 200 + s.id, 360, 360));
});
console.log(`public/img にキービジュアル ${HERO.length} 枚・スポット ${seed.spots.length} 枚を作成しました`);
