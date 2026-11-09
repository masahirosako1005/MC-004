// サンプルデータの値を「過去の活動データ」として取り込むための JSON（data/sample-activity.json）を作る。
// CLAUDE.md 1.8：値の取り込みは可。値を分析して仕様を決めることはしない。
// 使う列だけを読む。メールアドレス・LINE 関連・周回・アンケート（08・09）は使わない。
//
// 使い方: node scripts/import-sample.js [sample-data フォルダ]
'use strict';
const fs = require('fs');
const path = require('path');
const { parseCsvLine } = require('./make-seed');

const DEFAULT_DIR = path.join(__dirname, '..', '..', '..', 'sample-data');
const OUT = path.join(__dirname, '..', 'data', 'sample-activity.json');
const SEED = path.join(__dirname, '..', 'data', 'seed.json');

/** CSV を「列名 → 値」のオブジェクト配列で読む */
function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = parseCsvLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cols = parseCsvLine(l);
    const row = {};
    header.forEach((h, i) => { row[h] = (cols[i] ?? '').trim(); });
    return row;
  });
}

function need(row, key, file) {
  if (!(key in row)) throw new Error(`${file} に「${key}」列がありません`);
  return row[key];
}

const isDateTime = (s) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s);

/** 固定の乱数（毎回同じ「次やりたい」の架空データにするため） */
function mulberry32(a) {
  return function rand() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function build(dir, seed) {
  const f13 = '13_ユーザー一覧.csv';
  const f12 = '12_スタンプ獲得履歴.csv';
  const f18 = '18_特典獲得履歴.csv';
  const spotNames = new Set(seed.spots.map((s) => s.name));
  const blank = (s) => (s === '' ? null : s);

  const users = [];
  const userIds = new Set();
  for (const r of readCsv(path.join(dir, f13))) {
    const id = Number(need(r, 'ユーザーID', f13));
    if (!Number.isInteger(id) || id <= 0 || userIds.has(id)) continue;
    userIds.add(id);
    const at = need(r, '登録日時', f13);
    users.push({
      id,
      name: need(r, 'ユーザー名', f13),
      gender: blank(need(r, '性別', f13)),
      ageGroup: blank(need(r, '年代', f13)),
      region: blank(need(r, '居住地域', f13)),
      registeredAt: isDateTime(at) ? at : null,
    });
  }

  const visits = [];
  let skipped = 0;
  for (const r of readCsv(path.join(dir, f12))) {
    const userId = Number(need(r, 'ユーザID', f12));
    const spot = need(r, 'スポット名', f12);
    const at = need(r, '獲得日時', f12);
    if (!userIds.has(userId) || !spotNames.has(spot) || !isDateTime(at)) { skipped++; continue; }
    visits.push({ userId, spot, at });
  }

  const legacyRewards = [];
  for (const r of readCsv(path.join(dir, f18))) {
    const userId = Number(need(r, 'user_id', f18));
    const at = need(r, 'timestamp', f18);
    if (!userIds.has(userId) || !isDateTime(at)) { skipped++; continue; }
    legacyRewards.push({ userId, rewardName: need(r, 'reward_name', f18), prizeName: need(r, 'prize_name', f18), at });
  }

  // 架空の「次やりたい」：取り込んだ利用者の一部が、季節のイベントを 1〜2 件保存したことにする
  const rand = mulberry32(20261109);
  const items = seed.seasonalItems;
  const wishes = [];
  for (const u of users) {
    if (rand() >= 0.35) continue;
    const n = rand() < 0.5 ? 1 : 2;
    const picked = new Set();
    for (let k = 0; k < n; k++) picked.add(Math.floor(rand() * items.length));
    for (const idx of picked) {
      const it = items[idx];
      wishes.push({ userId: u.id, spotId: it.spotId, month: it.month, title: it.title, at: u.registeredAt });
    }
  }

  return {
    note: 'サンプルデータ（12・13・18）の値を取り込んだ過去の活動データ。wishes は架空データ。',
    users, visits, legacyRewards, wishes, skipped,
  };
}

if (require.main === module) {
  const dir = process.argv[2] || DEFAULT_DIR;
  const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
  const out = build(dir, seed);
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n', 'utf8');
  console.log(`sample-activity.json を作成しました（利用者 ${out.users.length}・来訪 ${out.visits.length}・特典 ${out.legacyRewards.length}・次やりたい ${out.wishes.length}・対応できず除外 ${out.skipped}）`);
}

module.exports = { build };
