'use strict';
// 事業者向けの API（認証なしのデモ機能）。設計書 15〜17 章。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const v = require('./validate');
const { HttpError } = require('./http-util');
const { nowIso } = require('./db');
const { todayJst } = require('./logic/dates');
const { itemStats, resolvePeriod, dashboard, addMonths, bizSpotIds, inList } = require('./logic/analytics');
const { insights, dormantUserIds, nearUserIds } = require('./logic/insights');
const { CATEGORIES } = require('./logic/eventStatus');
const { ITEM_COLS, itemJson } = require('./itemView');

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const IMAGE_MAX = 1024 * 1024;
const TARGETS = { savers: '保存した人', dormant: 'しばらく来ていない常連', near: 'あと1回で段階が上がる人', followers: 'フォロー中の人' };
const followerCount = (db, bid) => db.prepare('SELECT COUNT(DISTINCT f.user_id) AS c FROM follows f JOIN spots s ON s.id = f.spot_id WHERE s.business_id = ?').get(bid).c;

function bizId(ctx, raw, headers) {
  const id = v.id(raw);
  const row = ctx.db.prepare('SELECT access_code FROM businesses WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, '事業者が見つかりません');
  // 事業者コード（S3）：X-Biz-Code ヘッダーが一致したときだけ操作できる（利用者の認証とは別の、簡易な合言葉）
  if (row.access_code) {
    const given = String((headers && headers['x-biz-code']) || '');
    const want = String(row.access_code);
    const a = Buffer.from(given.padEnd(32, ' ').slice(0, 32));
    const b = Buffer.from(want.padEnd(32, ' ').slice(0, 32));
    if (given.length !== want.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, '事業者コードが違います');
  }
  return id;
}

/** 自店のイベントを取得（なければ 404） */
function ownItem(ctx, bid, rawId) {
  const itemId = v.id(rawId);
  const row = ctx.db.prepare(
    `SELECT ${ITEM_COLS} FROM seasonal_items i JOIN spots s ON s.id = i.spot_id WHERE i.id = ? AND s.business_id = ?`,
  ).get(itemId, bid);
  if (!row) throw new HttpError(404, 'イベントが見つかりません');
  return row;
}

/** 発信フォームの入力を検証して列の値にする */
function itemInput(ctx, bid, body) {
  const spotId = v.id(body.spotId, 'スポット');
  if (!ctx.db.prepare('SELECT 1 AS x FROM spots WHERE id = ? AND business_id = ?').get(spotId, bid)) {
    throw v.bad('この事業者のスポットを選んでください');
  }
  const title = v.str(body.title, { min: 1, max: 50, label: 'タイトル' });
  const description = v.str(body.description, { max: 300, label: '説明' }) || null;
  const startDate = v.optDate(body.startDate, '開始日');
  const endDate = v.optDate(body.endDate, '終了日');
  const startTime = v.optTime(body.startTime, '開始時刻');
  const endTime = v.optTime(body.endTime, '終了時刻');
  if (endDate && !startDate) throw v.bad('終了日を入れるときは開始日も入れてください');
  if (startDate && endDate) {
    if (endDate < startDate) throw v.bad('終了日は開始日より後にしてください');
    const days = (Date.parse(endDate) - Date.parse(startDate)) / 864e5;
    if (days > 92) throw v.bad('開催期間は 3 か月以内にしてください');
  }
  if (endTime && !startTime) throw v.bad('終了時刻を入れるときは開始時刻も入れてください');
  if (startTime && endTime && endTime <= startTime) throw v.bad('終了時刻は開始時刻より後にしてください');
  // 開始日があればその月をイベントの月にする
  const month = startDate ? Number(startDate.slice(5, 7)) : v.month(body.month);
  let category = null;
  if (body.category !== undefined && body.category !== null && body.category !== '') {
    if (!CATEGORIES.includes(body.category)) throw v.bad('カテゴリを選び直してください');
    category = body.category;
  }
  const eventCoupon = v.str(body.eventCoupon, { max: 50, label: 'イベント特典' }) || null;
  const earlyCoupon = v.str(body.earlyCoupon, { max: 50, label: '早期予約の特典' }) || null;
  let partnerSpotId = null;
  if (body.partnerSpotId !== undefined && body.partnerSpotId !== null && body.partnerSpotId !== '') {
    partnerSpotId = v.id(body.partnerSpotId, '連携先');
    const p = ctx.db.prepare('SELECT business_id FROM spots WHERE id = ?').get(partnerSpotId);
    if (!p || p.business_id === bid) throw v.bad('連携先は他の事業者のスポットを選んでください');
  }
  return {
    spotId, month, title, description, isLimited: body.isLimited === true ? 1 : 0,
    startDate, endDate, startTime, endTime, category, eventCoupon, earlyCoupon, partnerSpotId,
  };
}

function removeImageFile(ctx, name) {
  if (!name || !/^item-\d+-[0-9a-f]{12}\.(jpg|png|webp)$/.test(name)) return;
  try {
    fs.rmSync(path.join(ctx.uploadDir, name), { force: true });
  } catch (e) {
    console.error('[warn] 写真を削除できませんでした', name, e.message);
  }
}

/** ファイルの先頭の数バイトで画像の形式を判定する */
function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** 送信日時（日本時間の 'YYYY-MM-DDTHH:MM'）→ ISO */
const jstLocalToIso = (s) => new Date(`${s}:00+09:00`).toISOString();

const handlers = {
  async bizList(ctx) {
    // デモモードでは、入力の手間を省くためにコードのヒントも返す。本番（demoMode=false）では返さない
    const demo = !ctx.appConfig || ctx.appConfig.demoMode !== false;
    const rows = ctx.db.prepare('SELECT id, name, access_code FROM businesses ORDER BY id').all();
    return { body: rows.map((b) => ({ id: b.id, name: b.name, needsCode: !!b.access_code, demoCode: demo ? b.access_code : undefined })) };
  },

  /** 事業者コードの確認（画面でコードを入力したときに使う） */
  async bizVerify(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const b = ctx.db.prepare('SELECT welcome_back_coupon FROM businesses WHERE id = ?').get(bid);
    return { body: { ok: true, welcomeBackCoupon: b.welcome_back_coupon } };
  },

  /** おかえり特典の設定（R10） */
  async bizSetWelcome(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const coupon = v.str(body.coupon, { max: 50, label: 'おかえり特典' }) || null;
    ctx.db.prepare('UPDATE businesses SET welcome_back_coupon = ? WHERE id = ?').run(coupon, bid);
    return { body: { ok: true, welcomeBackCoupon: coupon } };
  },

  async bizItems(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const rows = ctx.db.prepare(
      `SELECT ${ITEM_COLS}, s.name AS spot_name FROM seasonal_items i
       JOIN spots s ON s.id = i.spot_id WHERE s.business_id = ? ORDER BY i.month, i.id`,
    ).all(bid);
    const stats = itemStats(ctx.db, rows.map((r) => r.id), null);
    const today = todayJst(ctx.now());
    return {
      body: rows.map((r) => ({
        ...itemJson(ctx.db, r, today, { forBusiness: true }),
        spotName: r.spot_name,
        ...(stats.get(r.id) || { saves: 0, done: 0, visits: 0, attracted: 0 }),
      })),
    };
  },

  async bizAddItem(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const x = itemInput(ctx, bid, body);
    const now = nowIso();
    const r = ctx.db.prepare(
      `INSERT INTO seasonal_items(spot_id, month, title, description, is_limited, start_date, end_date, start_time, end_time,
         category, event_coupon, early_coupon, partner_spot_id, partner_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(x.spotId, x.month, x.title, x.description, x.isLimited, x.startDate, x.endDate, x.startTime, x.endTime,
      x.category, x.eventCoupon, x.earlyCoupon, x.partnerSpotId, x.partnerSpotId ? 'pending' : null, now, now);
    return { status: 201, body: { id: Number(r.lastInsertRowid) } };
  },

  async bizUpdateItem(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const cur = ownItem(ctx, bid, params.itemId);
    const x = itemInput(ctx, bid, body);
    // 連携先を変えたら、あらためて承認を待つ
    const partnerStatus = !x.partnerSpotId ? null : (x.partnerSpotId === cur.partner_spot_id ? (cur.partner_status || 'pending') : 'pending');
    ctx.db.prepare(
      `UPDATE seasonal_items SET spot_id = ?, month = ?, title = ?, description = ?, is_limited = ?, start_date = ?, end_date = ?,
         start_time = ?, end_time = ?, category = ?, event_coupon = ?, early_coupon = ?, partner_spot_id = ?, partner_status = ?, updated_at = ?
       WHERE id = ?`,
    ).run(x.spotId, x.month, x.title, x.description, x.isLimited, x.startDate, x.endDate, x.startTime, x.endTime,
      x.category, x.eventCoupon, x.earlyCoupon, x.partnerSpotId, partnerStatus, nowIso(), cur.id);
    return { body: { ok: true } };
  },

  async bizDeleteItem(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const cur = ownItem(ctx, bid, params.itemId);
    ctx.db.prepare('DELETE FROM seasonal_items WHERE id = ?').run(cur.id);
    removeImageFile(ctx, cur.image);
    return { body: { ok: true } };
  },

  // ---------- 写真（設計書 17.4） ----------
  async bizItemImage(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const cur = ownItem(ctx, bid, params.itemId);
    const m = typeof body.data === 'string' ? /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.data) : null;
    if (!m) throw v.bad('写真の形式が正しくありません（JPEG・PNG・WebP）');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > IMAGE_MAX) throw v.bad('写真は 1MB 以下にしてください');
    const ext = sniffImage(buf);
    if (!ext) throw v.bad('写真の形式が正しくありません（JPEG・PNG・WebP）');
    fs.mkdirSync(ctx.uploadDir, { recursive: true });
    const name = `item-${cur.id}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(ctx.uploadDir, name), buf);
    ctx.db.prepare('UPDATE seasonal_items SET image = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), cur.id);
    removeImageFile(ctx, cur.image);
    return { status: 201, body: { image: `/uploads/${name}` } };
  },

  async bizDeleteItemImage(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const cur = ownItem(ctx, bid, params.itemId);
    ctx.db.prepare('UPDATE seasonal_items SET image = NULL, updated_at = ? WHERE id = ?').run(nowIso(), cur.id);
    removeImageFile(ctx, cur.image);
    return { body: { ok: true } };
  },

  async bizSpots(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    return { body: ctx.db.prepare('SELECT id, name, code FROM spots WHERE business_id = ? ORDER BY id').all(bid) };
  },

  async bizDashboard(ctx, { params, query, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const period = resolvePeriod(query.get('from') || '', query.get('to') || '', ctx.now());
    return {
      body: {
        ...dashboard(ctx.db, ctx.levels, bid, period),
        insights: insights(ctx.db, ctx.levels, bid, period, ctx.now()),
        voice: voiceOf(ctx.db, bid, period),
      },
    };
  },

  // ---------- 入力しながらのアドバイス（F-16-9） ----------
  async bizAdvice(ctx, { params, query, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const month = v.month(query.get('month'));
    const ids = bizSpotIds(ctx.db, bid);
    const today = todayJst(ctx.now());
    const thisYm = today.slice(0, 7);
    // 直近の（今月より前の）同じ月と、その前年
    let lastYm = `${thisYm.slice(0, 4)}-${String(month).padStart(2, '0')}`;
    if (lastYm >= thisYm) lastYm = addMonths(lastYm, -12);
    const prevYm = addMonths(lastYm, -12);
    const countYm = ctx.db.prepare(`SELECT COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) = ?`);
    const from12 = addMonths(thisYm, -12);
    const to12 = addMonths(thisYm, -1);
    const total12 = ctx.db.prepare(
      `SELECT COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) BETWEEN ? AND ?`,
    ).get(...ids, from12, to12).c;

    // 同じ月の地域の（他の事業者の）イベント
    const others = ctx.db.prepare(
      `SELECT i.title, b.name AS business_name FROM seasonal_items i JOIN spots s ON s.id = i.spot_id JOIN businesses b ON b.id = s.business_id
       WHERE i.month = ? AND s.business_id <> ? ORDER BY i.id`,
    ).all(month, bid);
    const own = ctx.db.prepare(`SELECT id FROM seasonal_items WHERE month = ? AND spot_id IN (${inList(ids)})`).all(month, ...ids).map((r) => r.id);
    const st = itemStats(ctx.db, own, null);
    let saves = 0; let attracted = 0;
    for (const s of st.values()) { saves += s.saves; attracted += s.attracted; }
    const saving = own.length
      ? ctx.db.prepare(`SELECT COUNT(DISTINCT user_id) AS c FROM wishes WHERE done_at IS NULL AND seasonal_item_id IN (${inList(own)})`).get(...own).c
      : 0;

    // 来訪が多い曜日・時間帯（その月の過去の来訪。少なければ直近 12 か月）
    let rows = ctx.db.prepare(
      `SELECT visit_date, created_at FROM visits WHERE spot_id IN (${inList(ids)}) AND CAST(substr(visit_date, 6, 2) AS INTEGER) = ? AND visit_date < ?`,
    ).all(...ids, month, today);
    if (rows.length < 20) {
      rows = ctx.db.prepare(
        `SELECT visit_date, created_at FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) BETWEEN ? AND ?`,
      ).all(...ids, from12, to12);
    }
    const wd = Array(7).fill(0); const hr = Array(24).fill(0);
    for (const r of rows) {
      const [y, m, d] = r.visit_date.split('-').map(Number);
      wd[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]++;
      hr[(new Date(r.created_at).getUTCHours() + 9) % 24]++;
    }
    let bestWd = 0; wd.forEach((c, i) => { if (c > wd[bestWd]) bestWd = i; });
    let bestH = 0; // 2 時間の幅で最も多い時間帯
    for (let i = 0; i < 23; i++) if (hr[i] + hr[i + 1] > hr[bestH] + hr[bestH + 1]) bestH = i;

    return {
      body: {
        month,
        lastYear: { month: lastYm, visits: countYm.get(...ids, lastYm).c },
        twoYearsAgo: { month: prevYm, visits: countYm.get(...ids, prevYm).c },
        monthlyAverage: Math.round(total12 / 12),
        regionEvents: { count: others.length, examples: others.slice(0, 3).map((o) => `${o.title}（${o.business_name}）`) },
        ownEvents: own.length,
        attractionRate: saves ? Math.round((attracted / saves) * 1000) / 10 : null,
        saving,
        bestSlot: rows.length ? { weekday: WEEKDAYS[bestWd], from: bestH, to: bestH + 2 } : null,
      },
    };
  },

  // ---------- お知らせ（F-15・F-16-11・12） ----------
  async bizNoticeTargets(ctx, { params, query, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const ids = bizSpotIds(ctx.db, bid);
    let savers = null;
    if (query.get('itemId')) {
      const it = ownItem(ctx, bid, query.get('itemId'));
      savers = ctx.db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM wishes WHERE seasonal_item_id = ? AND done_at IS NULL').get(it.id).c;
    }
    return {
      body: {
        savers,
        dormant: dormantUserIds(ctx.db, ids, todayJst(ctx.now())).length,
        near: nearUserIds(ctx.db, ctx.levels, ids).length,
        followers: followerCount(ctx.db, bid),
      },
    };
  },

  async bizAddNotice(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const target = body.target === undefined ? 'savers' : body.target;
    if (!TARGETS[target]) throw v.bad('お知らせの対象を選んでください');
    const message = v.str(body.message, { min: 1, max: 100, label: 'お知らせ' });
    let item = null;
    if (body.itemId !== undefined && body.itemId !== null && body.itemId !== '') {
      try { item = ownItem(ctx, bid, body.itemId); } catch { throw v.bad('この事業者のイベントを選んでください'); }
    }
    if (target === 'savers' && !item) throw v.bad('保存した人に送るときは、イベントを選んでください');

    // 送るタイミング
    const now = ctx.now();
    const schedule = body.schedule || 'now';
    let sendAt = now.toISOString();
    if (schedule === 'at') {
      if (typeof body.sendAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(body.sendAt)) throw v.bad('送信日時の形式が正しくありません');
      const t = new Date(jstLocalToIso(body.sendAt));
      if (Number.isNaN(t.getTime()) || t <= now) throw v.bad('送信日時は今より後にしてください');
      if (t - now > 366 * 864e5) throw v.bad('送信日時は 1 年以内にしてください');
      sendAt = t.toISOString();
    } else if (schedule === 'premonth') {
      if (!item) throw v.bad('「開催の前月」はイベントを選んだときだけ使えます');
      // 次に来るイベントの月（今月より後）の前月 1 日 9:00
      const thisYm = todayJst(now).slice(0, 7);
      let ym = `${thisYm.slice(0, 4)}-${String(item.month).padStart(2, '0')}`;
      if (ym <= thisYm) ym = addMonths(ym, 12);
      const t = new Date(`${addMonths(ym, -1)}-01T09:00:00+09:00`);
      sendAt = (t > now ? t : now).toISOString();
    } else if (schedule !== 'now') {
      throw v.bad('送るタイミングを選んでください');
    }

    const ids = bizSpotIds(ctx.db, bid);
    const r = ctx.db.prepare(
      'INSERT INTO biz_notices(business_id, seasonal_item_id, target, message, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(bid, item ? item.id : null, target, message, sendAt, nowIso());
    const noticeId = Number(r.lastInsertRowid);
    let recipients;
    if (target === 'savers') {
      recipients = ctx.db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM wishes WHERE seasonal_item_id = ? AND done_at IS NULL').get(item.id).c;
    } else if (target === 'followers') {
      // フォロー中の人は、表示する時点でフォローしている人に届く
      recipients = followerCount(ctx.db, bid);
    } else {
      // 常連・段階アップ向けは、登録した時点の対象者を記録する
      const users = target === 'dormant' ? dormantUserIds(ctx.db, ids, todayJst(now)) : nearUserIds(ctx.db, ctx.levels, ids);
      const ins = ctx.db.prepare('INSERT OR IGNORE INTO biz_notice_recipients(notice_id, user_id) VALUES (?, ?)');
      for (const u of users) ins.run(noticeId, u);
      recipients = users.length;
    }
    return { status: 201, body: { id: noticeId, recipients, sendAt, scheduled: sendAt > now.toISOString() } };
  },

  async bizNotices(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const now = ctx.now().toISOString();
    const rows = ctx.db.prepare(
      `SELECT n.id, n.target, n.message, n.send_at, n.created_at, n.seasonal_item_id, i.title, i.month,
         CASE WHEN n.target = 'savers'
           THEN (SELECT COUNT(DISTINCT w.user_id) FROM wishes w WHERE w.seasonal_item_id = n.seasonal_item_id AND w.done_at IS NULL)
           WHEN n.target = 'followers'
           THEN (SELECT COUNT(DISTINCT f.user_id) FROM follows f JOIN spots fs ON fs.id = f.spot_id WHERE fs.business_id = n.business_id)
           ELSE (SELECT COUNT(*) FROM biz_notice_recipients r WHERE r.notice_id = n.id) END AS recipients
       FROM biz_notices n LEFT JOIN seasonal_items i ON i.id = n.seasonal_item_id
       WHERE n.business_id = ? ORDER BY n.send_at DESC, n.id DESC LIMIT 30`,
    ).all(bid);
    const ids = bizSpotIds(ctx.db, bid);
    // 効果測定（R13）：送信後 60 日以内に自店スポットへ来訪した対象者の数
    const effectOf = ctx.db.prepare(
      `SELECT COUNT(DISTINCT v.user_id) AS c FROM visits v
       WHERE v.spot_id IN (${inList(ids)}) AND v.visit_date >= ? AND v.visit_date <= ?
         AND v.user_id IN (
           SELECT user_id FROM biz_notice_recipients WHERE notice_id = ?
           UNION SELECT w.user_id FROM wishes w WHERE ? = 'savers' AND w.seasonal_item_id = ?
           UNION SELECT f.user_id FROM follows f JOIN spots fs ON fs.id = f.spot_id WHERE ? = 'followers' AND fs.business_id = ?)`,
    );
    return {
      body: rows.map((r) => {
        // 来訪日（実効日付）が、送信日から 60 日以内のもの
        const sentDay = new Date(Date.parse(r.send_at) + 9 * 3600e3).toISOString().slice(0, 10);
        const endDay = new Date(Date.parse(r.send_at) + 9 * 3600e3 + 60 * 864e5).toISOString().slice(0, 10);
        const visitedAfter = r.send_at > now ? null : effectOf.get(...ids, sentDay, endDay, r.id, r.target, r.seasonal_item_id || 0, r.target, bid).c;
        return {
          id: r.id, target: r.target, targetLabel: TARGETS[r.target], message: r.message, sendAt: r.send_at, createdAt: r.created_at,
          title: r.title, month: r.month, recipients: r.recipients, scheduled: r.send_at > now, visitedAfter,
        };
      }),
    };
  },

  async bizCancelNotice(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const nid = v.id(params.noticeId);
    const n = ctx.db.prepare('SELECT send_at FROM biz_notices WHERE id = ? AND business_id = ?').get(nid, bid);
    if (!n) throw new HttpError(404, 'お知らせが見つかりません');
    if (n.send_at <= ctx.now().toISOString()) throw new HttpError(409, '送信済みのお知らせは取り消せません');
    ctx.db.prepare('DELETE FROM biz_notices WHERE id = ?').run(nid);
    return { body: { ok: true } };
  },

  // ---------- 連携イベント（F-16-13） ----------
  async bizPartnerSpots(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    return {
      body: ctx.db.prepare(
        'SELECT s.id, s.name, b.name AS business_name FROM spots s JOIN businesses b ON b.id = s.business_id WHERE s.business_id <> ? ORDER BY s.id',
      ).all(bid).map((s) => ({ id: s.id, name: s.name, businessName: s.business_name })),
    };
  },

  async bizPartnerRequests(ctx, { params, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const rows = ctx.db.prepare(
      `SELECT ${ITEM_COLS}, s.name AS spot_name, b.name AS owner_name, ps.name AS partner_spot_name FROM seasonal_items i
       JOIN spots s ON s.id = i.spot_id JOIN businesses b ON b.id = s.business_id
       JOIN spots ps ON ps.id = i.partner_spot_id
       WHERE ps.business_id = ? ORDER BY i.partner_status = 'pending' DESC, i.month, i.id`,
    ).all(bid);
    const today = todayJst(ctx.now());
    return {
      body: rows.map((r) => ({
        ...itemJson(ctx.db, r, today, { forBusiness: true }),
        spotName: r.spot_name, ownerName: r.owner_name, partnerSpotName: r.partner_spot_name, partnerStatus: r.partner_status || 'pending',
      })),
    };
  },

  async bizAnswerPartner(ctx, { params, body, headers }) {
    const bid = bizId(ctx, params.id, headers);
    const itemId = v.id(params.itemId);
    if (typeof body.approve !== 'boolean') throw v.bad('承認するかどうかを選んでください');
    const r = ctx.db.prepare(
      `UPDATE seasonal_items SET partner_status = ?
       WHERE id = ? AND partner_spot_id IN (SELECT id FROM spots WHERE business_id = ?)`,
    ).run(body.approve ? 'approved' : 'declined', itemId, bid);
    if (r.changes === 0) throw new HttpError(404, '連携の依頼が見つかりません');
    return { body: { ok: true } };
  },
};

/** 利用者の声：ひとこと（期間内）・フォロー数・四季コンプリート（設計書 18.3）。個人は分からない形で返す */
function voiceOf(db, bid, period) {
  const ids = bizSpotIds(db, bid);
  const fb = db.prepare(
    `SELECT rating, comment, created_at FROM feedback WHERE spot_id IN (${inList(ids)})
     AND substr(datetime(created_at, '+9 hours'), 1, 7) BETWEEN ? AND ? ORDER BY created_at DESC`,
  ).all(...ids, period.from, period.to);
  const dist = [0, 0, 0, 0, 0];
  for (const f of fb) dist[f.rating - 1]++;
  const avg = fb.length ? Math.round((fb.reduce((a, f) => a + f.rating, 0) / fb.length) * 10) / 10 : null;
  return {
    feedback: {
      count: fb.length, average: avg, distribution: dist,
      recent: fb.filter((f) => f.comment).slice(0, 5).map((f) => ({ rating: f.rating, comment: f.comment, date: f.created_at.slice(0, 10) })),
    },
    followers: followerCount(db, bid),
    seasonComplete: db.prepare(
      `SELECT COUNT(DISTINCT user_id) AS c FROM rewards WHERE kind = 'season' AND spot_id IN (${inList(ids)})`,
    ).get(...ids).c,
  };
}

// [メソッド, パス, 処理, 認証が必要か, 本文の上限]
const BIZ_ROUTES = [
  ['GET', '/api/biz/businesses', 'bizList'],
  ['GET', '/api/biz/:id/verify', 'bizVerify'],
  ['PUT', '/api/biz/:id/welcome', 'bizSetWelcome'],
  ['GET', '/api/biz/:id/items', 'bizItems'],
  ['POST', '/api/biz/:id/items', 'bizAddItem'],
  ['PUT', '/api/biz/:id/items/:itemId', 'bizUpdateItem'],
  ['DELETE', '/api/biz/:id/items/:itemId', 'bizDeleteItem'],
  ['POST', '/api/biz/:id/items/:itemId/image', 'bizItemImage', 1.6 * 1024 * 1024],
  ['DELETE', '/api/biz/:id/items/:itemId/image', 'bizDeleteItemImage'],
  ['GET', '/api/biz/:id/spots', 'bizSpots'],
  ['GET', '/api/biz/:id/dashboard', 'bizDashboard'],
  ['GET', '/api/biz/:id/advice', 'bizAdvice'],
  ['GET', '/api/biz/:id/notice-targets', 'bizNoticeTargets'],
  ['GET', '/api/biz/:id/notices', 'bizNotices'],
  ['POST', '/api/biz/:id/notices', 'bizAddNotice'],
  ['DELETE', '/api/biz/:id/notices/:noticeId', 'bizCancelNotice'],
  ['GET', '/api/biz/:id/partner-spots', 'bizPartnerSpots'],
  ['GET', '/api/biz/:id/partner-requests', 'bizPartnerRequests'],
  ['POST', '/api/biz/:id/partner-requests/:itemId', 'bizAnswerPartner'],
].map(([method, pattern, name, bodyLimit]) => [method, pattern, handlers[name], false, bodyLimit]);

module.exports = { BIZ_ROUTES };
