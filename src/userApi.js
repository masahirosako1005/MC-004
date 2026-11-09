'use strict';
// 利用者側のブラッシュアップの API（要件 F-17、設計書 18 章）。すべてログインが必要。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const v = require('./validate');
const { HttpError } = require('./http-util');
const { nowIso } = require('./db');
const { effectiveDate, yearMonth } = require('./logic/dates');
const { stampStage } = require('./logic/levels');
const { routeProgress } = require('./logic/progress');
const { seasonsBySpot, nextSteps, review, anniversary, SEASONS, SEASON_LABEL } = require('./logic/userExtras');
const { positionOf } = require('./mapLayout');

const PHOTO_MAX = 1024 * 1024;

/** 自分の来訪を取得（なければ 404） */
function ownVisit(ctx, user, raw) {
  const id = v.id(raw);
  const row = ctx.db.prepare('SELECT id, spot_id, visit_date FROM visits WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!row) throw new HttpError(404, '来訪の記録が見つかりません');
  return row;
}

function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
const PHOTO_RE = /^visit-\d+-[0-9a-f]{12}\.(jpg|png|webp)$/;
function removePhoto(ctx, name) {
  if (!name || !PHOTO_RE.test(name)) return;
  try { fs.rmSync(path.join(ctx.uploadDir, name), { force: true }); } catch (e) { console.error('[warn] 写真を削除できませんでした', e.message); }
}

const handlers = {
  async anniversary(ctx, { user }) {
    return { body: anniversary(ctx.db, user.id, effectiveDate(user, ctx.now())) };
  },

  async nextSteps(ctx, { user }) {
    return { body: nextSteps(ctx.db, ctx.levels, user, effectiveDate(user, ctx.now())) };
  },

  // ---------- イラストマップ ----------
  async map(ctx, { user }) {
    const ym = yearMonth(effectiveDate(user, ctx.now()));
    const spots = ctx.db.prepare('SELECT id, name FROM spots ORDER BY id').all();
    const counts = new Map(ctx.db.prepare('SELECT spot_id, COUNT(*) AS c FROM visits WHERE user_id = ? GROUP BY spot_id').all(user.id).map((r) => [r.spot_id, r.c]));
    const seasons = seasonsBySpot(ctx.db, user.id);
    const routes = ctx.db.prepare('SELECT id, name FROM routes ORDER BY id').all().map((r) => {
      const p = routeProgress(ctx.db, user.id, r.id, ym);
      return { id: r.id, name: r.name, spotIds: p.spots.map((s) => s.id), visitedThisMonth: p.spots.filter((s) => s.visited).map((s) => s.id) };
    });
    return {
      body: {
        spots: spots.map((s, i) => ({
          id: s.id, name: s.name, ...positionOf(s.name, i, spots.length),
          visits: counts.get(s.id) || 0, stage: stampStage(counts.get(s.id) || 0, ctx.levels),
          fourSeasons: (seasons.get(s.id)?.size || 0) === 4,
        })),
        routes,
      },
    };
  },

  // ---------- 年間ふりかえり ----------
  async review(ctx, { user, query }) {
    const date = effectiveDate(user, ctx.now());
    const year = query.get('year') ? v.id(query.get('year'), '年') : Number(date.slice(0, 4));
    if (year < 2000 || year > 2100) throw v.bad('年が正しくありません');
    const years = ctx.db.prepare('SELECT DISTINCT substr(visit_date, 1, 4) AS y FROM visits WHERE user_id = ? ORDER BY y DESC').all(user.id).map((r) => Number(r.y));
    return { body: { ...review(ctx.db, ctx.levels, user.id, year), years } };
  },

  // ---------- 思い出アルバム ----------
  async story(ctx, { user }) {
    const rows = ctx.db.prepare(
      `SELECT v.id, v.visit_date, v.spot_id, s.name AS spot_name, m.memo, m.image, f.rating, f.comment
       FROM visits v JOIN spots s ON s.id = v.spot_id
       LEFT JOIN visit_memories m ON m.visit_id = v.id LEFT JOIN feedback f ON f.visit_id = v.id
       WHERE v.user_id = ? ORDER BY v.visit_date DESC, v.id DESC LIMIT 200`,
    ).all(user.id);
    const seasons = seasonsBySpot(ctx.db, user.id);
    return {
      body: {
        visits: rows.map((r) => ({
          id: r.id, date: r.visit_date, spotId: r.spot_id, spotName: r.spot_name, memo: r.memo,
          hasPhoto: !!r.image, rating: r.rating, comment: r.comment,
        })),
        seasons: [...seasons.entries()].map(([spotId, set]) => ({ spotId, seasons: SEASONS.filter((x) => set.has(x)).map((x) => SEASON_LABEL[x]) })),
      },
    };
  },

  async saveMemory(ctx, { user, params, body }) {
    const visit = ownVisit(ctx, user, params.id);
    const memo = v.str(body.memo, { max: 200, label: 'メモ' }) || null;
    ctx.db.prepare(
      `INSERT INTO visit_memories(visit_id, user_id, memo, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(visit_id) DO UPDATE SET memo = excluded.memo, updated_at = excluded.updated_at`,
    ).run(visit.id, user.id, memo, nowIso());
    return { body: { ok: true } };
  },

  async savePhoto(ctx, { user, params, body }) {
    const visit = ownVisit(ctx, user, params.id);
    const m = typeof body.data === 'string' ? /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.data) : null;
    if (!m) throw v.bad('写真の形式が正しくありません（JPEG・PNG・WebP）');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > PHOTO_MAX) throw v.bad('写真は 1MB 以下にしてください');
    const ext = sniffImage(buf);
    if (!ext) throw v.bad('写真の形式が正しくありません（JPEG・PNG・WebP）');
    fs.mkdirSync(ctx.uploadDir, { recursive: true });
    const name = `visit-${visit.id}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(ctx.uploadDir, name), buf);
    const old = ctx.db.prepare('SELECT image FROM visit_memories WHERE visit_id = ?').get(visit.id);
    ctx.db.prepare(
      `INSERT INTO visit_memories(visit_id, user_id, image, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(visit_id) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at`,
    ).run(visit.id, user.id, name, nowIso());
    if (old) removePhoto(ctx, old.image);
    return { status: 201, body: { ok: true } };
  },

  async deletePhoto(ctx, { user, params }) {
    const visit = ownVisit(ctx, user, params.id);
    const old = ctx.db.prepare('SELECT image FROM visit_memories WHERE visit_id = ?').get(visit.id);
    ctx.db.prepare('UPDATE visit_memories SET image = NULL, updated_at = ? WHERE visit_id = ?').run(nowIso(), visit.id);
    if (old) removePhoto(ctx, old.image);
    return { body: { ok: true } };
  },

  /** 写真は本人だけが見られる（URL を推測されても他人には返さない） */
  async getPhoto(ctx, { user, params }) {
    const visit = ownVisit(ctx, user, params.id);
    const row = ctx.db.prepare('SELECT image FROM visit_memories WHERE visit_id = ?').get(visit.id);
    if (!row || !row.image || !PHOTO_RE.test(row.image)) throw new HttpError(404, '写真がありません');
    let data;
    try { data = fs.readFileSync(path.join(ctx.uploadDir, row.image)); } catch { throw new HttpError(404, '写真がありません'); }
    const type = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[row.image.split('.').pop()];
    return { raw: data, type };
  },

  // ---------- 「また来ます」のひとこと ----------
  async saveFeedback(ctx, { user, params, body }) {
    const visit = ownVisit(ctx, user, params.id);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw v.bad('また来たい度を 1〜5 で選んでください');
    const comment = v.str(body.comment, { max: 100, label: 'ひとこと' }) || null;
    ctx.db.prepare(
      `INSERT INTO feedback(user_id, spot_id, visit_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(visit_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, created_at = excluded.created_at`,
    ).run(user.id, visit.spot_id, visit.id, rating, comment, nowIso());
    return { body: { ok: true } };
  },

  // ---------- フォロー ----------
  async follow(ctx, { user, params }) {
    const id = v.id(params.id);
    if (!ctx.db.prepare('SELECT 1 AS x FROM spots WHERE id = ?').get(id)) throw new HttpError(404, 'スポットが見つかりません');
    ctx.db.prepare('INSERT OR IGNORE INTO follows(user_id, spot_id, created_at) VALUES (?, ?, ?)').run(user.id, id, nowIso());
    return { body: { following: true } };
  },

  async unfollow(ctx, { user, params }) {
    const id = v.id(params.id);
    ctx.db.prepare('DELETE FROM follows WHERE user_id = ? AND spot_id = ?').run(user.id, id);
    return { body: { following: false } };
  },

  // ---------- お知らせの一覧・既読 ----------
  async allNotices(ctx, { user }) {
    return { body: noticesFor(ctx, user, 30) };
  },

  async readNotices(ctx, { user, body }) {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100).map((x) => v.id(x)) : [];
    const ins = ctx.db.prepare('INSERT OR IGNORE INTO notice_reads(user_id, notice_id, read_at) VALUES (?, ?, ?)');
    const now = nowIso();
    for (const id of ids) ins.run(user.id, id, now);
    return { body: { ok: true } };
  },
};

/** 自分に届いているお知らせ（送信済み・90 日以内）。既読つき */
function noticesFor(ctx, user, limit) {
  const now = ctx.now().toISOString();
  const since = new Date(ctx.now().getTime() - 90 * 864e5).toISOString();
  const rows = ctx.db.prepare(
    `SELECT n.id, n.target, n.message, n.send_at, i.title, i.month, s.id AS spot_id, b.name AS business_name,
       EXISTS(SELECT 1 FROM notice_reads r WHERE r.user_id = ? AND r.notice_id = n.id) AS is_read
     FROM biz_notices n JOIN businesses b ON b.id = n.business_id
     LEFT JOIN seasonal_items i ON i.id = n.seasonal_item_id LEFT JOIN spots s ON s.id = i.spot_id
     WHERE n.send_at <= ? AND n.send_at >= ? AND (
       (n.target = 'savers' AND EXISTS(SELECT 1 FROM wishes w WHERE w.user_id = ? AND w.seasonal_item_id = n.seasonal_item_id AND w.done_at IS NULL))
       OR (n.target = 'followers' AND EXISTS(SELECT 1 FROM follows f JOIN spots fs ON fs.id = f.spot_id WHERE f.user_id = ? AND fs.business_id = n.business_id))
       OR (n.target IN ('dormant', 'near') AND EXISTS(SELECT 1 FROM biz_notice_recipients r WHERE r.notice_id = n.id AND r.user_id = ?)))
     ORDER BY n.send_at DESC, n.id DESC LIMIT ?`,
  ).all(user.id, now, since, user.id, user.id, user.id, limit);
  return rows.map((r) => ({
    id: r.id, message: r.message, createdAt: r.send_at, title: r.title, month: r.month,
    spotId: r.spot_id, businessName: r.business_name, read: r.is_read === 1,
  }));
}

const USER_ROUTES = [
  ['GET', '/api/next-steps', 'nextSteps'],
  ['GET', '/api/anniversary', 'anniversary'],
  ['GET', '/api/map', 'map'],
  ['GET', '/api/review', 'review'],
  ['GET', '/api/story', 'story'],
  ['PUT', '/api/visits/:id/memory', 'saveMemory'],
  ['POST', '/api/visits/:id/photo', 'savePhoto', 1.6 * 1024 * 1024],
  ['DELETE', '/api/visits/:id/photo', 'deletePhoto'],
  ['GET', '/api/visits/:id/photo', 'getPhoto'],
  ['PUT', '/api/visits/:id/feedback', 'saveFeedback'],
  ['POST', '/api/spots/:id/follow', 'follow'],
  ['DELETE', '/api/spots/:id/follow', 'unfollow'],
  ['GET', '/api/notices/all', 'allNotices'],
  ['POST', '/api/notices/read', 'readNotices'],
].map(([method, pattern, name, bodyLimit]) => [method, pattern, handlers[name], true, bodyLimit]);

module.exports = { USER_ROUTES, noticesFor };
