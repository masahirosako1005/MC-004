// デモ用の「架空の」過去の活動データ（data/demo-activity.json）を作る。
// サンプルデータ（10 月中心）だけではダッシュボードの利用イメージが伝わらないため、
// 直近 12 か月にわたる来訪・再訪・回遊・「次やりたい」を、固定の乱数で生成する。
// 傾向（季節・曜日・時間帯の重み、利用者タイプの割合）はデモ用に設計した架空の値で、
// サンプルデータの値を分析して決めたものではない（CLAUDE.md 1.8）。
//
// 使い方: node scripts/make-demo-activity.js
'use strict';
const fs = require('fs');
const path = require('path');

const SEED = path.join(__dirname, '..', 'data', 'seed.json');
const SAMPLE = path.join(__dirname, '..', 'data', 'sample-activity.json');
const OUT = path.join(__dirname, '..', 'data', 'demo-activity.json');

const END = '2026-11-09'; // データの最終日（デモの「今日」）
const START_YM = '2024-12'; // 2 年分（前年との比較や「新規」の判定が自然になるように）
const NEW_USERS = 4000;
const ID_BASE = 9900000;

function mulberry32(a) {
  return function rand() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(42);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
function weighted(items, weightOf) {
  const total = items.reduce((a, x) => a + weightOf(x), 0);
  let r = rand() * total;
  for (const x of items) { r -= weightOf(x); if (r <= 0) return x; }
  return items[items.length - 1];
}
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const pad = (n) => String(n).padStart(2, '0');

// ---- 期間 ----
function monthsFrom(startYm, endDate) {
  const out = [];
  let [y, m] = startYm.split('-').map(Number);
  const [ey, em] = endDate.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${pad(m)}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}
const MONTHS = monthsFrom(START_YM, END);
// 利用がゆるやかに伸びている想定（古い月 0.85 → 最新の月 1.15）
const GROWTH = new Map(MONTHS.map((ym, i) => [ym, 0.85 + 0.3 * (i / (MONTHS.length - 1))]));
const monthWeight = (ym) => MONTH_W[Number(ym.slice(5, 7))] * GROWTH.get(ym);
// 期間の前から使っている利用者の割合（最初の月に登録済みとして扱う）
const EXISTING_RATE = 0.6;
const daysIn = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const lastDay = (ym) => (ym === END.slice(0, 7) ? Number(END.slice(8, 10)) : daysIn(ym));

// 架空の重み（デモ用の設計値）
const MONTH_W = { 1: 0.8, 2: 0.6, 3: 0.9, 4: 1.2, 5: 1.3, 6: 0.8, 7: 1.0, 8: 1.3, 9: 1.0, 10: 1.4, 11: 1.1, 12: 0.7 };
const WEEKDAY_W = [1.8, 0.7, 0.6, 0.7, 0.8, 1.2, 1.9]; // 日〜土
const DAY_HOURS = [[9, 0.5], [10, 1.0], [11, 1.3], [12, 1.1], [13, 1.4], [14, 1.5], [15, 1.3], [16, 1.0], [17, 0.6]];
const NIGHT_HOURS = [[16, 0.4], [17, 1.0], [18, 1.6], [19, 1.8], [20, 1.3], [21, 0.6]];

function randomDay(ym, minDay = 1) {
  const max = lastDay(ym);
  if (minDay > max) return null;
  const [y, m] = ym.split('-').map(Number);
  const days = [];
  for (let d = minDay; d <= max; d++) days.push(d);
  const d = weighted(days, (x) => WEEKDAY_W[new Date(Date.UTC(y, m - 1, x)).getUTCDay()]);
  return `${ym}-${pad(d)}`;
}
function randomTime(spotName) {
  const hours = /夜市/.test(spotName) ? NIGHT_HOURS : DAY_HOURS;
  const [h] = weighted(hours, (x) => x[1]);
  return `${pad(h)}:${pad(int(0, 59))}:${pad(int(0, 59))}`;
}

function build(seed, sample) {
  const spots = seed.spots;
  const items = seed.seasonalItems;
  const eventMonths = new Map(spots.map((s) => [s.id, new Set(items.filter((i) => i.spotId === s.id).map((i) => i.month))]));
  // 属性の区分名だけを使う（各区分の割合はデモ用の架空の重み）
  const labels = (key) => [...new Set(sample.users.map((u) => u[key]).filter(Boolean))].sort();
  const regions = labels('region');
  const GENDER = [['女性', 50], ['男性', 45], ['その他', 5]];
  const AGE = [['10代', 6], ['20代', 24], ['30代', 24], ['40代', 20], ['50代', 15], ['60代以上', 11]];

  const users = [];
  const visits = [];
  const wishes = [];
  const seen = new Set(); // 同じ人・同じスポット・同じ日は 1 件
  function addVisit(userId, spot, date) {
    if (!date || date > END) return false;
    const key = `${userId}:${spot.id}:${date}`;
    if (seen.has(key)) return false;
    seen.add(key);
    visits.push({ userId, spot: spot.name, at: `${date} ${randomTime(spot.name)}` });
    return true;
  }
  function chooseSpot(favorites, ym) {
    const m = Number(ym.slice(5, 7));
    const pool = rand() < 0.6 ? favorites : spots;
    return weighted(pool, (s) => (eventMonths.get(s.id).has(m) ? 2.2 : 1));
  }
  function activeMonths(fromDate) {
    return MONTHS.filter((ym) => ym >= fromDate.slice(0, 7));
  }
  function simulate(userId, regDate, nVisits, existing) {
    const favorites = Array.from({ length: int(1, 3) }, () => pick(spots));
    const months = activeMonths(regDate);
    // 新しく登録した人の初回来訪は登録の月。以前からの利用者はどの月から来てもよい
    const firstYm = regDate.slice(0, 7);
    if (!existing) addVisit(userId, chooseSpot(favorites, firstYm), randomDay(firstYm, Number(regDate.slice(8, 10))));
    for (let k = existing ? 0 : 1; k < nVisits; k++) {
      const ym = weighted(months, monthWeight);
      addVisit(userId, chooseSpot(favorites, ym), randomDay(ym, ym === firstYm ? Number(regDate.slice(8, 10)) : 1));
    }
    // 回遊：一部の人が、ある月にルートのスポットをすべて回る
    if (nVisits >= 3 && rand() < 0.45) {
      const laps = int(1, nVisits >= 6 ? 3 : 1);
      for (let l = 0; l < laps; l++) {
        const route = pick(seed.routes);
        const ym = weighted(months, monthWeight);
        for (const sid of route.spotIds) addVisit(userId, spots.find((s) => s.id === sid), randomDay(ym));
      }
    }
    // 次やりたい：これから来る月のイベントを保存し、一部はその月に来訪（＝誘致）
    if (rand() < 0.45) {
      const n = int(1, 3);
      for (let k = 0; k < n; k++) {
        const ym = pick(months);
        const m = Number(ym.slice(5, 7));
        const cands = items.filter((i) => i.month === m);
        if (!cands.length) continue;
        const it = pick(cands);
        const savedAt = `${regDate} ${randomTime('')}`;
        wishes.push({ userId, spotId: it.spotId, month: it.month, title: it.title, at: savedAt });
        if (rand() < 0.55) addVisit(userId, spots.find((s) => s.id === it.spotId), randomDay(ym));
      }
    }
  }

  // 1) 架空の新しい利用者：登録月は 2 年間に散らばる（最近ほど多い）
  for (let n = 1; n <= NEW_USERS; n++) {
    const id = ID_BASE + n;
    // 6 割は期間の前からの利用者（期間の初日に登録済みとして扱い、来訪は全期間に散らばる）、残りは月ごとに新しく登録
    const existing = rand() < EXISTING_RATE;
    const regDate = existing ? `${START_YM}-01` : randomDay(weighted(MONTHS, (x) => MONTH_W[Number(x.slice(5, 7))]));
    if (!regDate) continue;
    users.push({
      id, name: `旅人${n}`,
      gender: weighted(GENDER, (x) => x[1])[0],
      ageGroup: weighted(AGE, (x) => x[1])[0],
      region: pick(regions) || null,
      registeredAt: `${regDate} ${randomTime('')}`,
    });
    const type = rand();
    // 一度きり 40%／ときどき（2〜5 回）40%／常連（6〜15 回）20%
    const nVisits = type < 0.4 ? 1 : type < 0.8 ? int(2, 5) : int(6, 15);
    simulate(id, regDate, nVisits, existing);
  }

  // 2) サンプルデータの利用者：半数が登録後に再訪する（登録日より前の来訪は作らない）
  for (const u of sample.users) {
    if (!u.registeredAt || rand() >= 0.5) continue;
    const regDate = u.registeredAt.slice(0, 10);
    const favorites = [pick(spots)];
    const times = int(1, 4);
    for (let k = 0; k < times; k++) {
      const months = activeMonths(regDate);
      const ym = pick(months);
      addVisit(u.id, chooseSpot(favorites, ym), randomDay(ym, ym === regDate.slice(0, 7) ? Number(regDate.slice(8, 10)) : 1));
    }
  }

  return {
    note: 'デモ用の架空の活動データ（固定の乱数で生成）。サンプルデータの値ではない。',
    emailPrefix: 'demo-gen-',
    users, visits, legacyRewards: [], wishes,
  };
}

if (require.main === module) {
  const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
  const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  const out = build(seed, sample);
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n', 'utf8');
  console.log(`demo-activity.json を作成しました（新しい利用者 ${out.users.length}・来訪 ${out.visits.length}・次やりたい ${out.wishes.length}）`);
}

module.exports = { build };
