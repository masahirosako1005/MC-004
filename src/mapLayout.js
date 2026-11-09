'use strict';
// イラストマップ上のスポットの位置（0〜100 の架空の座標。実在の地図ではない）。
// 名前が一致しないスポットは円周上に並べる。
const LAYOUT = {
  '雪雫の音楽堂（鈴風高原）': { x: 22, y: 24 },
  '星綾の潮見台（星凪諸島・薄青岬）': { x: 78, y: 18 },
  '虹灯りの夜市（虹帆町）': { x: 58, y: 52 },
  '灯雲の石畳通り（星綴港）': { x: 70, y: 68 },
  '月花の風車丘（月灯集落）': { x: 33, y: 52 },
  '瑠璃凪の水鏡湖（雫森谷）': { x: 18, y: 76 },
  '風詠みの灯台（白波離島）': { x: 88, y: 86 },
};

function positionOf(name, index, total) {
  if (LAYOUT[name]) return LAYOUT[name];
  const a = (index / Math.max(1, total)) * Math.PI * 2;
  return { x: Math.round(50 + 35 * Math.cos(a)), y: Math.round(50 + 35 * Math.sin(a)) };
}

module.exports = { positionOf };
