// 初期データ（data/seed.json）を作るスクリプト。
// サンプルデータ「12_スタンプ獲得履歴.csv」からは「スポット名」列の値だけを取り込む（CLAUDE.md 1.8）。
// それ以外（事業者・説明・座標・コード・特典・ルート・季節の楽しみ・デモ利用者）はすべて架空のデータ。
//
// 使い方: node scripts/make-seed.js [CSV のパス]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CSV = path.join(__dirname, '..', '..', '..', 'sample-data', '12_スタンプ獲得履歴.csv');
const OUT = path.join(__dirname, '..', 'data', 'seed.json');

// --- CSV から「スポット名」列の値だけを取り出す（引用符付きの値にも対応） ---
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function readSpotNames(csvPath) {
  const text = fs.readFileSync(csvPath, 'utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = parseCsvLine(lines[0]);
  const idx = header.indexOf('スポット名');
  if (idx < 0) throw new Error('「スポット名」列が見つかりません');
  const names = [];
  for (const line of lines.slice(1)) {
    const name = (parseCsvLine(line)[idx] || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// --- 架空のコンテンツ（スポット名ごと）。ない名前には汎用の内容を使う ---
const CONTENT = {
  '雪雫の音楽堂（鈴風高原）': {
    business: '鈴風高原音楽協会',
    description: '高原の木立に建つ小さな音楽堂。季節ごとに響きが変わる。',
    coupon: 'オルゴール工房 参加料100円引き',
    items: [
      ['雪明かりの夜想曲コンサート', '雪の反射光だけで照らす夜のピアノ演奏会。', true],
      ['春告げの野外リハーサル見学', '雪どけの芝生で楽団の練習をのぞける。', false],
      ['星空オルゴール工房', '夏休みだけの手作りオルゴール体験。', true],
      ['紅葉ホールの弦楽四重奏', '窓いっぱいの紅葉を背に聴く室内楽。', false],
    ],
  },
  '星綾の潮見台（星凪諸島・薄青岬）': {
    business: '薄青岬ガイドの会',
    description: '岬の先端にある展望台。潮と星の両方を楽しめる。',
    coupon: 'ガイドツアー ホットドリンク1杯サービス',
    items: [
      ['冬空の天の川観察会', '空気が澄む季節だけの満天の星。', false],
      ['潮風ピクニック', '新緑の芝生で潮風を感じるお弁当タイム。', false],
      ['夜光虫の青い海', '夏の夜だけ現れる青く光る波打ち際。', true],
      ['渡り鳥ウォッチング', '南へ向かう渡り鳥の群れを双眼鏡で。', false],
    ],
  },
  '虹灯りの夜市（虹帆町）': {
    business: '虹帆町夜市組合',
    description: '七色の提灯が連なる港町の夜市。',
    coupon: '夜市の屋台 1品50円引き',
    items: [
      ['春いちご屋台', '摘みたていちごの串やスイーツが並ぶ。', false],
      ['あじさい灯籠市', '雨の日だけ灯るあじさい色の灯籠。', true],
      ['月見だんご屋台', '十五夜に合わせたおだんごの食べ比べ。', false],
      ['冬灯りのホットりんご屋台', '湯気の立つホットりんごジュースで温まる。', true],
    ],
  },
  '灯雲の石畳通り（星綴港）': {
    business: '星綴港商店会',
    description: 'ガス灯が並ぶ港の石畳通り。小さな店がひしめく。',
    coupon: '加盟店で使える 100円割引',
    items: [
      ['初売り福袋さんぽ', '通りの店がそろって出す小さな福袋めぐり。', false],
      ['桜ランタンのナイトウォーク', '桜色のランタンが石畳を照らす春の夜。', true],
      ['風鈴の小道', '軒先の風鈴が鳴る夏の涼み歩き。', false],
      ['秋の古書市', '港の倉庫から出てきた古書が並ぶ。', false],
    ],
  },
  '月花の風車丘（月灯集落）': {
    business: '月灯ファーム',
    description: '白い風車が回る丘。季節の花畑が広がる。',
    coupon: '花摘み体験 1束おまけ',
    items: [
      ['早咲き菜の花の丘', '寒さの中で一足早く咲く菜の花。', false],
      ['風車とネモフィラの丘', '丘一面が青く染まる数週間だけの景色。', true],
      ['ひまわり迷路', '背丈を超えるひまわりの迷路に挑戦。', false],
      ['風車のライトアップ', '晩秋の夜、風車が灯りをまとう。', false],
    ],
  },
  '瑠璃凪の水鏡湖（雫森谷）': {
    business: '雫森谷ボートハウス',
    description: '風のない日は空を映す鏡のような湖。',
    coupon: '貸しボート 10分延長サービス',
    items: [
      ['雪どけの水鏡ボート', '残雪の山が湖面に映る朝のボート。', false],
      ['ホタルの夕べ', '湖畔の小川に舞うホタルの光。', true],
      ['湖畔の新そば', '谷の新そばを湖を眺めながら。', false],
      ['氷上の星見カフェ', '凍った湖のほとりで星を見ながら一休み。', true],
    ],
  },
  '風詠みの灯台（白波離島）': {
    business: '白波離島灯台守の会',
    description: '離島の岬に立つ白い灯台。風の音が詩のように響く。',
    coupon: '灯台記念ポストカード プレゼント',
    items: [
      ['初日の出の灯台開放', '元日だけ開く灯台の上から初日の出を。', true],
      ['灯台レンズ見学', '春の公開日に巨大なレンズを間近で。', false],
      ['夕凪サンセットクルーズ', '灯台を海から眺める夏の夕暮れ。', false],
      ['灯台ヒストリーツアー', '灯台守の暮らしを聞く秋のツアー。', false],
    ],
  },
};

const GENERIC = (name) => ({
  business: `${name}事業者`,
  description: `${name}の紹介文（架空）。`,
  coupon: '記念品プレゼント',
  items: [
    ['春の楽しみ', '春だけの体験（架空）。', false],
    ['夏の楽しみ', '夏だけの体験（架空）。', true],
    ['秋の楽しみ', '秋だけの体験（架空）。', false],
    ['冬の楽しみ', '冬だけの体験（架空）。', false],
  ],
});

// 架空のルート（スポット名の並び順の番号で指定）
const ROUTES = [
  { name: '港と夜市の灯りめぐり', description: '夜市・石畳通り・灯台を巡る灯りのルート。', coupon: '星綴港 ルート制覇記念 灯りのしおり', spots: [2, 3, 6] },
  { name: '高原と湖の静けさめぐり', description: '音楽堂・湖・風車の丘を巡る静かなルート。', coupon: '雫森谷 ルート制覇記念 ハーブティー1杯', spots: [0, 5, 4] },
  { name: '海辺の絶景めぐり', description: '潮見台・灯台・石畳通りを巡る海辺のルート。', coupon: '薄青岬 ルート制覇記念 絵はがきセット', spots: [1, 6, 3] },
];

function randomCode(used) {
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let s = 'NS-';
    for (const b of crypto.randomBytes(6)) s += ALPHA[b % ALPHA.length];
    if (!used.has(s)) { used.add(s); return s; }
  }
}

function build(names) {
  const used = new Set();
  const businesses = [];
  const spots = [];
  const seasonalItems = [];
  names.forEach((name, i) => {
    const c = CONTENT[name] || GENERIC(name);
    businesses.push({
      id: i + 1, name: c.business, description: `${c.business}（架空の事業者）`,
      // 事業者画面の操作に使う 6 桁のコード（架空・デモ用）
      accessCode: String(100000 + parseInt(crypto.createHash('sha256').update(`biz:${i + 1}:${c.business}`).digest('hex').slice(0, 8), 16) % 900000),
    });
    spots.push({
      id: i + 1,
      name,
      businessId: i + 1,
      description: c.description,
      // 架空の座標（実在の場所を示すものではない）
      lat: Number((35 + i * 0.01).toFixed(4)),
      lng: Number((135 + i * 0.01).toFixed(4)),
      code: randomCode(used),
      revisitCoupon: c.coupon,
    });
    // 季節の楽しみ：スポットごとに 3 か月おきに 4 件（月はずらして全月をカバー）
    const start = (i % 3) + 1;
    c.items.forEach(([title, description, limited], k) => {
      seasonalItems.push({ spotId: i + 1, month: start + k * 3, title, description, isLimited: limited });
    });
  });
  const routes = ROUTES
    .map((r, i) => ({ id: i + 1, name: r.name, description: r.description, routeCoupon: r.coupon, spotIds: r.spots.filter((s) => s < names.length).map((s) => s + 1) }))
    .filter((r) => r.spotIds.length >= 2);
  return {
    note: 'スポット名のみサンプルデータから取り込み。その他はすべて架空のデータ。',
    // パスワードは入れない（npm run reset のときに生成し data/demo-login.txt に書き出す）
    demoUser: { email: 'demo@example.com', nickname: 'デモ旅人' },
    businesses,
    spots,
    routes,
    seasonalItems,
  };
}

if (require.main === module) {
  const csv = process.argv[2] || DEFAULT_CSV;
  const names = readSpotNames(csv);
  if (names.length === 0) throw new Error('スポット名が 1 件もありません');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(build(names), null, 2) + '\n', 'utf8');
  console.log(`seed.json を作成しました（スポット ${names.length} 件）`);
}

module.exports = { parseCsvLine, readSpotNames, build };
