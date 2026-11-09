'use strict';
// API の各処理（設計書 8 章）
const auth = require('./auth');
const v = require('./validate');
const { HttpError } = require('./http-util');
const { nowIso } = require('./db');
const { effectiveDate, isValidDate, yearMonth, monthOf } = require('./logic/dates');
const { stampStage, appRank } = require('./logic/levels');
const { checkin, routeProgress, completionCount } = require('./logic/progress');
const { resolvePeriod, dashboard, itemStats } = require('./logic/analytics');
const { insights } = require('./logic/insights');

function meInfo(ctx, user) {
  const { db, levels, now } = ctx;
  const date = effectiveDate(user, now());
  const completions = completionCount(db, user.id);
  const rank = appRank(completions, levels);
  return {
    nickname: user.nickname,
    email: user.email,
    date,
    isDemoDate: !!user.demo_date,
    completions,
    rank,
    rankName: rank > 0 ? levels.appRanks[rank - 1].name : null,
    nextRank: rank < levels.appRanks.length ? levels.appRanks[rank] : null,
    stampStages: levels.stampStages,
    appRanks: levels.appRanks,
  };
}

const spotStageMap = (db, userId, levels) => {
  const rows = db.prepare('SELECT spot_id, COUNT(*) AS c FROM visits WHERE user_id = ? GROUP BY spot_id').all(userId);
  const m = new Map();
  for (const r of rows) m.set(r.spot_id, { visits: r.c, stage: stampStage(r.c, levels) });
  return m;
};

const handlers = {
  // ---------- 認証 ----------
  async register(ctx, { body }) {
    const email = v.email(body.email);
    const password = v.password(body.password);
    const nickname = v.str(body.nickname, { min: 1, max: 20, label: 'ニックネーム' });
    let userId;
    try {
      const r = ctx.db.prepare('INSERT INTO users(email, password_hash, nickname, created_at) VALUES (?, ?, ?, ?)')
        .run(email, auth.hashPassword(password), nickname, nowIso());
      userId = Number(r.lastInsertRowid);
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'このメールアドレスはすでに登録されています');
      throw e;
    }
    const token = auth.createSession(ctx.db, userId);
    return { status: 201, body: { ok: true }, headers: { 'Set-Cookie': auth.sessionCookie(token) } };
  },

  async login(ctx, { body }) {
    const fail = new HttpError(401, 'メールアドレスまたはパスワードが違います');
    if (typeof body.email !== 'string' || typeof body.password !== 'string' || body.password.length > 200) throw fail;
    const row = ctx.db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(body.email.trim().toLowerCase());
    const ok = auth.verifyPassword(body.password, row ? row.password_hash : auth.DUMMY_HASH);
    if (!row || !ok) throw fail;
    const token = auth.createSession(ctx.db, row.id);
    return { body: { ok: true }, headers: { 'Set-Cookie': auth.sessionCookie(token) } };
  },

  async logout(ctx, { token }) {
    auth.destroySession(ctx.db, token);
    return { body: { ok: true }, headers: { 'Set-Cookie': auth.clearCookie() } };
  },

  // ---------- 利用者 ----------
  async me(ctx, { user }) {
    return { body: meInfo(ctx, user) };
  },

  async setDemoDate(ctx, { user, body }) {
    let d = body.date;
    if (d !== null) {
      if (!isValidDate(d)) throw v.bad('日付の形式が正しくありません');
    }
    ctx.db.prepare('UPDATE users SET demo_date = ? WHERE id = ?').run(d, user.id);
    return { body: meInfo(ctx, { ...user, demo_date: d }) };
  },

  // ---------- 季節の楽しみ・スポット ----------
  async seasonal(ctx, { user, query }) {
    const date = effectiveDate(user, ctx.now());
    const month = query.get('month') ? v.month(query.get('month')) : monthOf(date);
    const items = ctx.db.prepare(
      `SELECT i.id, i.month, i.title, i.description, i.is_limited, s.id AS spot_id, s.name AS spot_name, b.name AS business_name,
         EXISTS(SELECT 1 FROM wishes w WHERE w.user_id = ? AND w.seasonal_item_id = i.id AND w.done_at IS NULL) AS wished
       FROM seasonal_items i JOIN spots s ON s.id = i.spot_id LEFT JOIN businesses b ON b.id = s.business_id
       WHERE i.month = ? ORDER BY i.is_limited DESC, i.id`,
    ).all(user.id, month);
    return {
      body: {
        month,
        items: items.map((r) => ({
          id: r.id, month: r.month, title: r.title, description: r.description, isLimited: r.is_limited === 1,
          spotId: r.spot_id, spotName: r.spot_name, businessName: r.business_name, wished: r.wished === 1,
        })),
      },
    };
  },

  async spots(ctx, { user }) {
    const stages = spotStageMap(ctx.db, user.id, ctx.levels);
    const rows = ctx.db.prepare(
      'SELECT s.id, s.name, s.description, b.name AS business_name FROM spots s LEFT JOIN businesses b ON b.id = s.business_id ORDER BY s.id',
    ).all();
    return {
      body: rows.map((s) => ({
        id: s.id, name: s.name, description: s.description, businessName: s.business_name,
        visits: stages.get(s.id)?.visits || 0, stage: stages.get(s.id)?.stage || 0,
      })),
    };
  },

  async spot(ctx, { user, params }) {
    const id = v.id(params.id);
    const s = ctx.db.prepare(
      'SELECT s.id, s.name, s.description, b.name AS business_name FROM spots s LEFT JOIN businesses b ON b.id = s.business_id WHERE s.id = ?',
    ).get(id);
    if (!s) throw new HttpError(404, 'スポットが見つかりません');
    const st = spotStageMap(ctx.db, user.id, ctx.levels).get(id) || { visits: 0, stage: 0 };
    const items = ctx.db.prepare('SELECT id, month, title, description, is_limited FROM seasonal_items WHERE spot_id = ? ORDER BY month, id').all(id);
    const lastVisit = ctx.db.prepare('SELECT MAX(visit_date) AS d FROM visits WHERE user_id = ? AND spot_id = ?').get(user.id, id).d;
    return {
      body: {
        id: s.id, name: s.name, description: s.description, businessName: s.business_name,
        visits: st.visits, stage: st.stage, lastVisit,
        items: items.map((i) => ({ id: i.id, month: i.month, title: i.title, description: i.description, isLimited: i.is_limited === 1 })),
      },
    };
  },

  async routes(ctx, { user }) {
    const ym = yearMonth(effectiveDate(user, ctx.now()));
    const routes = ctx.db.prepare('SELECT id, name, description, route_coupon FROM routes ORDER BY id').all();
    const cnt = ctx.db.prepare('SELECT COUNT(*) AS c FROM route_completions WHERE user_id = ? AND route_id = ?');
    const thisMonth = ctx.db.prepare('SELECT 1 AS x FROM route_completions WHERE user_id = ? AND route_id = ? AND year_month = ?');
    return {
      body: {
        yearMonth: ym,
        routes: routes.map((r) => ({
          id: r.id, name: r.name, description: r.description, coupon: r.route_coupon,
          progress: routeProgress(ctx.db, user.id, r.id, ym),
          completions: cnt.get(user.id, r.id).c,
          completedThisMonth: !!thisMonth.get(user.id, r.id, ym),
        })),
      },
    };
  },

  // ---------- 次やりたい ----------
  async wishes(ctx, { user }) {
    const rows = ctx.db.prepare(
      `SELECT w.id, w.month, w.memo, w.done_at, w.spot_id, s.name AS spot_name, i.id AS item_id, i.title AS item_title
       FROM wishes w JOIN spots s ON s.id = w.spot_id LEFT JOIN seasonal_items i ON i.id = w.seasonal_item_id
       WHERE w.user_id = ? ORDER BY w.done_at IS NOT NULL, w.month, w.id`,
    ).all(user.id);
    return {
      body: rows.map((r) => ({
        id: r.id, month: r.month, memo: r.memo, done: !!r.done_at, spotId: r.spot_id, spotName: r.spot_name,
        itemId: r.item_id, itemTitle: r.item_title,
      })),
    };
  },

  async addWish(ctx, { user, body }) {
    const memo = v.str(body.memo, { max: 200, label: 'メモ' });
    let spotId; let month; let itemId = null;
    if (body.itemId !== undefined && body.itemId !== null) {
      itemId = v.id(body.itemId, '季節の楽しみ');
      const item = ctx.db.prepare('SELECT spot_id, month FROM seasonal_items WHERE id = ?').get(itemId);
      if (!item) throw new HttpError(404, '季節の楽しみが見つかりません');
      const dup = ctx.db.prepare('SELECT 1 AS x FROM wishes WHERE user_id = ? AND seasonal_item_id = ? AND done_at IS NULL').get(user.id, itemId);
      if (dup) throw new HttpError(409, 'すでに「次やりたい」に保存されています');
      spotId = item.spot_id; month = item.month;
    } else {
      spotId = v.id(body.spotId, 'スポット');
      month = v.month(body.month);
      if (!ctx.db.prepare('SELECT 1 AS x FROM spots WHERE id = ?').get(spotId)) throw new HttpError(404, 'スポットが見つかりません');
      if (!memo) throw v.bad('やりたいことを入力してください');
    }
    const r = ctx.db.prepare('INSERT INTO wishes(user_id, seasonal_item_id, spot_id, month, memo, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, itemId, spotId, month, memo || null, nowIso());
    return { status: 201, body: { id: Number(r.lastInsertRowid) } };
  },

  async updateWish(ctx, { user, params, body }) {
    const id = v.id(params.id);
    if (typeof body.done !== 'boolean') throw v.bad('状態の指定が正しくありません');
    const r = ctx.db.prepare('UPDATE wishes SET done_at = ? WHERE id = ? AND user_id = ?').run(body.done ? nowIso() : null, id, user.id);
    if (r.changes === 0) throw new HttpError(404, '見つかりません');
    return { body: { ok: true } };
  },

  async deleteWish(ctx, { user, params }) {
    const id = v.id(params.id);
    const r = ctx.db.prepare('DELETE FROM wishes WHERE id = ? AND user_id = ?').run(id, user.id);
    if (r.changes === 0) throw new HttpError(404, '見つかりません');
    return { body: { ok: true } };
  },

  // ---------- 来訪記録 ----------
  async checkin(ctx, { user, body }) {
    const code = v.str(body.code, { min: 1, max: 40, label: 'コード' }).toUpperCase();
    const method = ['qr', 'code', 'demo'].includes(body.method) ? body.method : null;
    if (!method) throw v.bad('記録方法が正しくありません');
    const { lat, lng } = v.location(body.lat, body.lng);
    const date = effectiveDate(user, ctx.now());
    const result = checkin(ctx.db, ctx.levels, { userId: user.id, code, lat, lng, method, date });
    return { status: 201, body: result };
  },

  // ---------- マイパスポート ----------
  async passport(ctx, { user }) {
    const { db, levels } = ctx;
    const stages = spotStageMap(db, user.id, levels);
    const spots = db.prepare('SELECT id, name FROM spots ORDER BY id').all().map((s) => ({
      id: s.id, name: s.name, visits: stages.get(s.id)?.visits || 0, stage: stages.get(s.id)?.stage || 0,
    }));
    const rewards = db.prepare(
      'SELECT id, kind, title, coupon, used_at, created_at FROM rewards WHERE user_id = ? ORDER BY used_at IS NOT NULL, id DESC',
    ).all(user.id).map((r) => ({ id: r.id, kind: r.kind, title: r.title, coupon: r.coupon, used: !!r.used_at, usedAt: r.used_at }));
    const visits = db.prepare(
      `SELECT v.visit_date, v.lat, v.method, s.name FROM visits v JOIN spots s ON s.id = v.spot_id
       WHERE v.user_id = ? ORDER BY v.visit_date DESC, v.id DESC LIMIT 100`,
    ).all(user.id).map((r) => ({ date: r.visit_date, spotName: r.name, locationKnown: r.lat !== null, method: r.method }));
    return { body: { me: meInfo(ctx, user), spots, rewards, visits } };
  },

  async useReward(ctx, { user, params }) {
    const id = v.id(params.id);
    const r = ctx.db.prepare('UPDATE rewards SET used_at = ? WHERE id = ? AND user_id = ? AND used_at IS NULL').run(nowIso(), id, user.id);
    if (r.changes === 0) {
      const exists = ctx.db.prepare('SELECT used_at FROM rewards WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!exists) throw new HttpError(404, '特典が見つかりません');
      throw new HttpError(409, 'この特典はすでに使用済みです');
    }
    return { body: { ok: true } };
  },

  // ---------- 事業者（認証なしのデモ機能） ----------
  async bizList(ctx) {
    return { body: ctx.db.prepare('SELECT id, name FROM businesses ORDER BY id').all() };
  },

  async bizItems(ctx, { params }) {
    const bid = bizId(ctx, params.id);
    const rows = ctx.db.prepare(
      `SELECT i.id, i.month, i.title, i.description, i.is_limited, s.name AS spot_name FROM seasonal_items i
       JOIN spots s ON s.id = i.spot_id WHERE s.business_id = ? ORDER BY i.month, i.id`,
    ).all(bid);
    const stats = itemStats(ctx.db, rows.map((r) => r.id), null);
    return {
      body: rows.map((r) => ({
        id: r.id, month: r.month, title: r.title, description: r.description, isLimited: r.is_limited === 1, spotName: r.spot_name,
        ...(stats.get(r.id) || { saves: 0, done: 0, visits: 0, attracted: 0 }),
      })),
    };
  },

  async bizDashboard(ctx, { params, query }) {
    const bid = bizId(ctx, params.id);
    const period = resolvePeriod(query.get('from') || '', query.get('to') || '', ctx.now());
    return { body: { ...dashboard(ctx.db, ctx.levels, bid, period), insights: insights(ctx.db, ctx.levels, bid, period, ctx.now()) } };
  },

  // ---------- 保存した人へのお知らせ（F-15） ----------
  async bizAddNotice(ctx, { params, body }) {
    const bid = bizId(ctx, params.id);
    const itemId = v.id(body.itemId, 'イベント');
    const message = v.str(body.message, { min: 1, max: 100, label: 'お知らせ' });
    const item = ctx.db.prepare(
      'SELECT i.id FROM seasonal_items i JOIN spots s ON s.id = i.spot_id WHERE i.id = ? AND s.business_id = ?',
    ).get(itemId, bid);
    if (!item) throw v.bad('この事業者のイベントを選んでください');
    ctx.db.prepare('INSERT INTO biz_notices(business_id, seasonal_item_id, message, created_at) VALUES (?, ?, ?, ?)')
      .run(bid, itemId, message, nowIso());
    const { c } = ctx.db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM wishes WHERE seasonal_item_id = ? AND done_at IS NULL').get(itemId);
    return { status: 201, body: { recipients: c } };
  },

  async bizNotices(ctx, { params }) {
    const bid = bizId(ctx, params.id);
    const rows = ctx.db.prepare(
      `SELECT n.id, n.message, n.created_at, i.title, i.month,
         (SELECT COUNT(DISTINCT w.user_id) FROM wishes w WHERE w.seasonal_item_id = n.seasonal_item_id AND w.done_at IS NULL) AS recipients
       FROM biz_notices n JOIN seasonal_items i ON i.id = n.seasonal_item_id
       WHERE n.business_id = ? ORDER BY n.id DESC LIMIT 20`,
    ).all(bid);
    return { body: rows.map((r) => ({ id: r.id, message: r.message, createdAt: r.created_at, title: r.title, month: r.month, recipients: r.recipients })) };
  },

  async myNotices(ctx, { user }) {
    const since = new Date(ctx.now().getTime() - 90 * 864e5).toISOString();
    const rows = ctx.db.prepare(
      `SELECT n.id, n.message, n.created_at, i.title, i.month, s.id AS spot_id, s.name AS spot_name, b.name AS business_name
       FROM biz_notices n JOIN seasonal_items i ON i.id = n.seasonal_item_id JOIN spots s ON s.id = i.spot_id
       JOIN businesses b ON b.id = n.business_id
       WHERE n.created_at >= ? AND EXISTS(SELECT 1 FROM wishes w WHERE w.user_id = ? AND w.seasonal_item_id = n.seasonal_item_id AND w.done_at IS NULL)
       ORDER BY n.id DESC LIMIT 5`,
    ).all(since, user.id);
    return {
      body: rows.map((r) => ({
        id: r.id, message: r.message, createdAt: r.created_at, title: r.title, month: r.month,
        spotId: r.spot_id, spotName: r.spot_name, businessName: r.business_name,
      })),
    };
  },

  async bizAddItem(ctx, { params, body }) {
    const bid = bizId(ctx, params.id);
    const spotId = v.id(body.spotId, 'スポット');
    const month = v.month(body.month);
    const title = v.str(body.title, { min: 1, max: 50, label: 'タイトル' });
    const description = v.str(body.description, { max: 300, label: '説明' });
    const spot = ctx.db.prepare('SELECT 1 AS x FROM spots WHERE id = ? AND business_id = ?').get(spotId, bid);
    if (!spot) throw v.bad('この事業者のスポットを選んでください');
    const r = ctx.db.prepare('INSERT INTO seasonal_items(spot_id, month, title, description, is_limited, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(spotId, month, title, description || null, body.isLimited === true ? 1 : 0, nowIso());
    return { status: 201, body: { id: Number(r.lastInsertRowid) } };
  },

  async bizDeleteItem(ctx, { params }) {
    const bid = bizId(ctx, params.id);
    const itemId = v.id(params.itemId);
    const r = ctx.db.prepare(
      'DELETE FROM seasonal_items WHERE id = ? AND spot_id IN (SELECT id FROM spots WHERE business_id = ?)',
    ).run(itemId, bid);
    if (r.changes === 0) throw new HttpError(404, '見つかりません');
    return { body: { ok: true } };
  },

  async bizSpots(ctx, { params }) {
    const bid = bizId(ctx, params.id);
    return { body: ctx.db.prepare('SELECT id, name, code FROM spots WHERE business_id = ? ORDER BY id').all(bid) };
  },

  async allSpotCodes(ctx) {
    // デモ用チェックインボタン用：スポット名とコード
    return { body: ctx.db.prepare('SELECT id, name, code FROM spots ORDER BY id').all() };
  },
};

function bizId(ctx, raw) {
  const id = v.id(raw);
  if (!ctx.db.prepare('SELECT 1 AS x FROM businesses WHERE id = ?').get(id)) throw new HttpError(404, '事業者が見つかりません');
  return id;
}

// [メソッド, パス, 処理, 認証が必要か]
const ROUTES = [
  ['POST', '/api/auth/register', 'register', false],
  ['POST', '/api/auth/login', 'login', false],
  ['POST', '/api/auth/logout', 'logout', false],
  ['GET', '/api/me', 'me', true],
  ['PUT', '/api/me/demo-date', 'setDemoDate', true],
  ['GET', '/api/seasonal', 'seasonal', true],
  ['GET', '/api/spots', 'spots', true],
  ['GET', '/api/spots/:id', 'spot', true],
  ['GET', '/api/routes', 'routes', true],
  ['GET', '/api/wishes', 'wishes', true],
  ['POST', '/api/wishes', 'addWish', true],
  ['PATCH', '/api/wishes/:id', 'updateWish', true],
  ['DELETE', '/api/wishes/:id', 'deleteWish', true],
  ['POST', '/api/checkin', 'checkin', true],
  ['GET', '/api/checkin/demo-spots', 'allSpotCodes', true],
  ['GET', '/api/passport', 'passport', true],
  ['POST', '/api/rewards/:id/use', 'useReward', true],
  ['GET', '/api/biz/businesses', 'bizList', false],
  ['GET', '/api/biz/:id/items', 'bizItems', false],
  ['POST', '/api/biz/:id/items', 'bizAddItem', false],
  ['DELETE', '/api/biz/:id/items/:itemId', 'bizDeleteItem', false],
  ['GET', '/api/biz/:id/spots', 'bizSpots', false],
  ['GET', '/api/biz/:id/dashboard', 'bizDashboard', false],
  ['GET', '/api/biz/:id/notices', 'bizNotices', false],
  ['POST', '/api/biz/:id/notices', 'bizAddNotice', false],
  ['GET', '/api/notices', 'myNotices', true],
].map(([method, pattern, name, needAuth]) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { method, re, keys, handler: handlers[name], needAuth };
});

function matchRoute(method, pathname) {
  let pathMatched = false;
  for (const r of ROUTES) {
    const m = r.re.exec(pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { route: r, params };
  }
  return { route: null, pathMatched };
}

module.exports = { matchRoute };
