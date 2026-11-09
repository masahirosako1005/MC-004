'use strict';
// デモ用の追加データ（data/demo-extras.json）を投入する。すべて架空のデータ。
// - 季節のイベントの開催日時・カテゴリ・特典・写真・連携
// - 過去の利用者のフォロー・ひとこと・四季コンプリート
// - デモ利用者の 2 年分の履歴（来訪記録の処理をそのまま使うので、特典・回遊・段階が正しく積み上がる）
// - 事業者からのお知らせ（送信済み・予約）
// 一度投入したら meta テーブルに記録し、二度目は何もしない。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tx, nowIso } = require('./db');
const { checkin } = require('./logic/progress');
const { seasonOf } = require('./logic/userExtras');
const { dormantUserIds, nearUserIds } = require('./logic/insights');
const { makeIllustration } = require('./logic/illustration');

/** 文字列から 0〜1（毎回同じ結果） */
function hash01(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

function savePng(uploadDir, prefix, id, theme, seed) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const name = `${prefix}-${id}-${crypto.randomBytes(6).toString('hex')}.png`;
  fs.writeFileSync(path.join(uploadDir, name), makeIllustration(theme, seed));
  return name;
}

function applyDemoExtras(db, levels, extras, { uploadDir, demoEmail, now = new Date() }) {
  db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)');
  if (db.prepare("SELECT 1 AS x FROM meta WHERE key = 'demo_extras'").get()) return false;
  const spotByName = new Map(db.prepare('SELECT id, name, code, business_id, revisit_coupon FROM spots').all().map((s) => [s.name, s]));
  const itemByTitle = new Map(db.prepare('SELECT id, title, spot_id, month FROM seasonal_items').all().map((i) => [i.title, i]));
  const bizByName = new Map(db.prepare('SELECT id, name FROM businesses').all().map((b) => [b.name, b.id]));
  const iso = (d) => new Date(`${d}T10:00:00+09:00`).toISOString();

  // ---- 1. 季節のイベントの詳細（開催日時・カテゴリ・特典・写真・連携） ----
  tx(db, () => {
    const upd = db.prepare(
      `UPDATE seasonal_items SET category = ?, start_date = ?, end_date = ?, start_time = ?, end_time = ?, event_coupon = ?, early_coupon = ?,
         partner_spot_id = ?, partner_status = ?, image = COALESCE(?, image), month = COALESCE(?, month) WHERE id = ?`,
    );
    // 初期データのイベントは、デモ開始より前に発信されていたことにする（フォローの「新着」と区別するため）
    if (extras.seedItemsCreatedAt) db.prepare('UPDATE seasonal_items SET created_at = ?').run(extras.seedItemsCreatedAt);
    // 最近発信された新しいイベント
    const insI = db.prepare(
      `INSERT INTO seasonal_items(spot_id, month, title, description, is_limited, start_date, end_date, start_time, end_time,
         category, event_coupon, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const x of extras.newItems || []) {
      const s = spotByName.get(x.spot);
      if (!s) continue;
      const at = new Date(now.getTime() - (x.createdDaysAgo || 0) * 864e5).toISOString();
      const r = insI.run(s.id, Number(x.startDate.slice(5, 7)), x.title, x.description || null, x.isLimited ? 1 : 0, x.startDate, x.endDate || null,
        x.startTime || null, x.endTime || null, x.category || null, x.eventCoupon || null, at, at);
      const id = Number(r.lastInsertRowid);
      if (x.image) db.prepare('UPDATE seasonal_items SET image = ? WHERE id = ?').run(savePng(uploadDir, 'item', id, x.image, id * 7 + 3), id);
      itemByTitle.set(x.title, { id, title: x.title, spot_id: s.id, month: Number(x.startDate.slice(5, 7)) });
    }
    // おかえり特典（R10）
    const updWelcome = db.prepare('UPDATE businesses SET welcome_back_coupon = ? WHERE id = ?');
    for (const [name, coupon] of Object.entries(extras.businesses || {})) if (bizByName.has(name)) updWelcome.run(coupon, bizByName.get(name));
    let n = 0;
    for (const [title, x] of Object.entries(extras.items || {})) {
      const it = itemByTitle.get(title);
      if (!it) continue;
      const partner = x.partner ? spotByName.get(x.partner) : null;
      const image = x.image ? savePng(uploadDir, 'item', it.id, x.image, it.id * 7 + 3) : null;
      upd.run(x.category || null, x.startDate || null, x.endDate || null, x.startTime || null, x.endTime || null, x.eventCoupon || null, x.earlyCoupon || null,
        partner ? partner.id : null, partner ? (x.partnerStatus || 'pending') : null, image,
        x.startDate ? Number(x.startDate.slice(5, 7)) : null, it.id);
      n++;
    }
    return n;
  });

  // ---- 2. 過去の利用者：フォロー・ひとこと・四季コンプリート ----
  tx(db, () => {
    const comments = extras.comments || {};
    // フォロー：同じスポットに 3 回以上来た人の半分
    const regulars = db.prepare(
      `SELECT v.user_id, v.spot_id, MIN(v.created_at) AS first FROM visits v JOIN users u ON u.id = v.user_id
       WHERE u.is_imported = 1 GROUP BY v.user_id, v.spot_id HAVING COUNT(*) >= 3`,
    ).all();
    const insF = db.prepare('INSERT OR IGNORE INTO follows(user_id, spot_id, created_at) VALUES (?, ?, ?)');
    for (const r of regulars) if (hash01(`f:${r.user_id}:${r.spot_id}`) < 0.5) insF.run(r.user_id, r.spot_id, r.first);

    // ひとこと：来訪の 2 割強。また来たい度は高めに分布、感想は 3 割強
    const vs = db.prepare(
      'SELECT v.id, v.user_id, v.spot_id, v.created_at FROM visits v JOIN users u ON u.id = v.user_id WHERE u.is_imported = 1',
    ).all();
    const insFb = db.prepare('INSERT OR IGNORE INTO feedback(user_id, spot_id, visit_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const v of vs) {
      if (hash01(`fb:${v.id}`) >= 0.22) continue;
      const x = hash01(`r:${v.id}`);
      const rating = x < 0.45 ? 5 : x < 0.8 ? 4 : x < 0.93 ? 3 : x < 0.98 ? 2 : 1;
      const pool = comments[String(rating)] || [];
      const comment = pool.length && hash01(`c:${v.id}`) < 0.35 ? pool[Math.floor(hash01(`p:${v.id}`) * pool.length)] : null;
      insFb.run(v.user_id, v.spot_id, v.id, rating, comment, v.created_at);
    }

    // 四季コンプリート：4 季節そろった（利用者, スポット）に称号と特典
    const bySeason = new Map();
    for (const r of db.prepare(
      `SELECT v.user_id, v.spot_id, v.visit_date, v.created_at FROM visits v JOIN users u ON u.id = v.user_id
       WHERE u.is_imported = 1 ORDER BY v.visit_date`,
    ).all()) {
      const k = `${r.user_id}:${r.spot_id}`;
      if (!bySeason.has(k)) bySeason.set(k, { set: new Set(), done: null });
      const e = bySeason.get(k);
      e.set.add(seasonOf(Number(r.visit_date.slice(5, 7))));
      if (e.set.size === 4 && !e.done) e.done = r;
    }
    const spotById = new Map([...spotByName.values()].map((s) => [s.id, s]));
    const insR = db.prepare(
      `INSERT INTO rewards(user_id, kind, spot_id, year_month, title, coupon, used_at, created_at)
       VALUES (?, 'season', ?, ?, ?, ?, ?, ?)`,
    );
    for (const [k, e] of bySeason) {
      if (!e.done) continue;
      const [uid, sid] = k.split(':').map(Number);
      const s = spotById.get(sid);
      const used = hash01(`su:${k}`) < 0.5 ? e.done.created_at : null;
      insR.run(uid, sid, e.done.visit_date.slice(0, 7), `${s.name}の四季を知る人`, `四季コンプリート記念：${s.revisit_coupon}`, used, e.done.created_at);
    }
  });

  // ---- 3. デモ利用者の 2 年分の履歴（来訪記録の処理をそのまま使う） ----
  const du = extras.demoUser;
  const demo = demoEmail ? db.prepare('SELECT id FROM users WHERE email = ?').get(demoEmail.toLowerCase()) : null;
  if (du && demo && db.prepare('SELECT COUNT(*) AS c FROM visits WHERE user_id = ?').get(demo.id).c === 0) {
    const visitIds = new Map();
    for (const [date, spotName] of du.visits) {
      const s = spotByName.get(spotName);
      if (!s) continue;
      const r = checkin(db, levels, { userId: demo.id, code: s.code, lat: null, lng: null, method: 'qr', date });
      visitIds.set(`${date}|${spotName}`, r.visitId);
    }
    tx(db, () => {
      // 来訪の記録日時を、その日の日中にそろえる（時間帯の集計が自然になるように）
      for (const [key, id] of visitIds) {
        const date = key.split('|')[0];
        const h = 10 + Math.floor(hash01(key) * 8);
        db.prepare('UPDATE visits SET created_at = ? WHERE id = ?').run(new Date(`${date}T${String(h).padStart(2, '0')}:20:00+09:00`).toISOString(), id);
      }
      // 少し前までの特典は使用済みにする
      if (du.usedRewardsBefore) {
        db.prepare('UPDATE rewards SET used_at = ? WHERE user_id = ? AND used_at IS NULL AND year_month < ?')
          .run(nowIso(), demo.id, du.usedRewardsBefore.slice(0, 7));
      }
      // 思い出・写真・ひとこと
      const insM = db.prepare('INSERT OR REPLACE INTO visit_memories(visit_id, user_id, memo, image, updated_at) VALUES (?, ?, ?, ?, ?)');
      const insFb = db.prepare('INSERT OR REPLACE INTO feedback(user_id, spot_id, visit_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const m of du.memories || []) {
        const vid = visitIds.get(`${m.date}|${m.spot}`);
        if (!vid) continue;
        const photo = m.photo ? savePng(uploadDir, 'visit', vid, m.photo, vid * 13 + 5) : null;
        insM.run(vid, demo.id, m.memo || null, photo, iso(m.date));
        if (m.rating) insFb.run(demo.id, spotByName.get(m.spot).id, vid, m.rating, m.comment || null, iso(m.date));
      }
      // 次やりたい
      const insW = db.prepare('INSERT INTO wishes(user_id, seasonal_item_id, spot_id, month, memo, planned_date, done_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const w of du.wishes || []) {
        const it = db.prepare('SELECT id, spot_id, month FROM seasonal_items WHERE title = ?').get(w.title);
        if (it) insW.run(demo.id, it.id, it.spot_id, it.month, w.memo || null, w.plannedDate || null, w.done ? nowIso() : null, iso('2026-08-08'));
      }
      // フォロー（お知らせより前にフォローしていたことにする）
      const insF = db.prepare('INSERT OR IGNORE INTO follows(user_id, spot_id, created_at) VALUES (?, ?, ?)');
      for (const name of du.follows || []) {
        const s = spotByName.get(name);
        if (s) insF.run(demo.id, s.id, iso('2026-08-08'));
      }
    });
  }

  // ---- 4. 事業者からのお知らせ（送信済み・予約） ----
  tx(db, () => {
    const insN = db.prepare('INSERT INTO biz_notices(business_id, seasonal_item_id, target, message, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const insRc = db.prepare('INSERT OR IGNORE INTO biz_notice_recipients(notice_id, user_id) VALUES (?, ?)');
    const today = new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
    for (const n of extras.notices || []) {
      const bid = bizByName.get(n.business);
      if (!bid) continue;
      const it = n.item ? itemByTitle.get(n.item) : null;
      const sendAt = n.sendInDays !== undefined
        ? new Date(now.getTime() + n.sendInDays * 864e5).toISOString()
        : new Date(now.getTime() - (n.daysAgo || 0) * 864e5 - 60e3).toISOString();
      const r = insN.run(bid, it ? it.id : null, n.target, n.message, sendAt, nowIso());
      if (n.target === 'dormant' || n.target === 'near') {
        const ids = db.prepare('SELECT id FROM spots WHERE business_id = ?').all(bid).map((x) => x.id);
        const users = n.target === 'dormant' ? dormantUserIds(db, ids, today) : nearUserIds(db, levels, ids);
        for (const u of users) insRc.run(Number(r.lastInsertRowid), u);
      }
    }
    db.prepare("INSERT INTO meta(key, value) VALUES ('demo_extras', ?)").run(nowIso());
  });
  return true;
}

module.exports = { applyDemoExtras };
