'use strict';
// 来訪記録・スタンプ・回遊・アプリ段階のロジック（設計書 6 章）
const { HttpError } = require('../http-util');
const { tx, nowIso } = require('../db');
const { yearMonth } = require('./dates');
const { stampStage, appRank } = require('./levels');
const { inEventWindow } = require('./eventStatus');
const { seasonsBySpot } = require('./userExtras');

function visitCount(db, userId, spotId) {
  return db.prepare('SELECT COUNT(*) AS c FROM visits WHERE user_id = ? AND spot_id = ?').get(userId, spotId).c;
}

function completionCount(db, userId) {
  return db.prepare('SELECT COUNT(*) AS c FROM route_completions WHERE user_id = ?').get(userId).c;
}

/** ルートの、指定年月での進み具合 */
function routeProgress(db, userId, routeId, ym) {
  const rows = db.prepare(
    `SELECT s.id, s.name,
       EXISTS(SELECT 1 FROM visits v WHERE v.user_id = ? AND v.spot_id = s.id AND substr(v.visit_date, 1, 7) = ?) AS visited
     FROM route_spots rs JOIN spots s ON s.id = rs.spot_id WHERE rs.route_id = ? ORDER BY s.id`,
  ).all(userId, ym, routeId);
  const spots = rows.map((r) => ({ id: r.id, name: r.name, visited: r.visited === 1 }));
  return { spots, visited: spots.filter((s) => s.visited).length, total: spots.length };
}

/**
 * 来訪を記録し、ボーナスを判定する。
 * @returns 画面の演出に使う結果
 */
function checkin(db, levels, { userId, code, lat, lng, method, date, welcomeBackDays = 180 }) {
  const spot = db.prepare(
    'SELECT s.id, s.name, s.revisit_coupon, s.business_id, b.name AS business_name, b.welcome_back_coupon FROM spots s LEFT JOIN businesses b ON b.id = s.business_id WHERE s.code = ?',
  ).get(code);
  if (!spot) throw new HttpError(404, 'このQRコードは読み取れませんでした');
  const ym = yearMonth(date);

  return tx(db, () => {
    const now = nowIso();
    const rankBefore = appRank(completionCount(db, userId), levels);
    let visitId;
    try {
      visitId = db.prepare('INSERT INTO visits(user_id, spot_id, visit_date, lat, lng, method, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userId, spot.id, date, lat, lng, method, now).lastInsertRowid;
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, '今日の足あとはもう残っています。また別の日に「おかえりなさい」を言わせてください');
      throw e;
    }

    const rewards = [];
    const insReward = db.prepare(
      `INSERT INTO rewards(user_id, kind, spot_id, route_id, stage, year_month, title, coupon, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // スタンプ段階（初回で段階 1 になったときも含めて、上がったらボーナス）
    const visits = visitCount(db, userId, spot.id);
    const stage = stampStage(visits, levels);
    const prevStage = stampStage(visits - 1, levels);
    if (stage > prevStage) {
      const title = `${spot.name}の「${levels.stampStages[stage - 1].name}」`;
      // year_month には来訪の年月を入れる（ダッシュボードの期間判定に使う）
      const r = insReward.run(userId, 'stamp', spot.id, null, stage, ym, title, spot.revisit_coupon, now);
      rewards.push({ id: Number(r.lastInsertRowid), kind: 'stamp', title, coupon: spot.revisit_coupon, stage });
    }

    // 四季コンプリート（設計書 18.2）：同じスポットで 4 季節そろったら 1 回だけ
    const seasons = seasonsBySpot(db, userId).get(spot.id);
    let seasonComplete = false;
    if (seasons && seasons.size === 4
      && !db.prepare("SELECT 1 AS x FROM rewards WHERE user_id = ? AND kind = 'season' AND spot_id = ?").get(userId, spot.id)) {
      const title = `${spot.name}の四季を知る人`;
      const coupon = `四季コンプリート記念：${spot.revisit_coupon}`;
      const r = db.prepare(
        `INSERT INTO rewards(user_id, kind, spot_id, route_id, stage, year_month, title, coupon, created_at)
         VALUES (?, 'season', ?, NULL, NULL, ?, ?, ?, ?)`,
      ).run(userId, spot.id, ym, title, coupon, now);
      rewards.push({ id: Number(r.lastInsertRowid), kind: 'season', title, coupon });
      seasonComplete = true;
    }

    // おかえり特典（R10）：この事業者のスポットに 2 回以上来ていて、前回から welcomeBackDays 日以上空いた再訪に、年月ごと 1 回
    if (spot.business_id && spot.welcome_back_coupon) {
      const prev = db.prepare(
        `SELECT COUNT(*) AS c, MAX(visit_date) AS last FROM visits v JOIN spots s ON s.id = v.spot_id
         WHERE v.user_id = ? AND s.business_id = ? AND v.id <> ?`,
      ).get(userId, spot.business_id, Number(visitId));
      const gapDays = prev.last ? Math.round((Date.parse(date) - Date.parse(prev.last)) / 864e5) : 0;
      const already = db.prepare(
        `SELECT 1 AS x FROM rewards r JOIN spots s ON s.id = r.spot_id WHERE r.user_id = ? AND r.kind = 'welcome' AND s.business_id = ? AND r.year_month = ?`,
      ).get(userId, spot.business_id, ym);
      if (prev.c >= 2 && gapDays >= welcomeBackDays && !already) {
        const title = `${spot.business_name}へ、おかえりなさい`;
        const r = insReward.run(userId, 'welcome', spot.id, null, null, ym, title, spot.welcome_back_coupon, now);
        rewards.push({ id: Number(r.lastInsertRowid), kind: 'welcome', title, coupon: spot.welcome_back_coupon });
      }
    }

    // 早期予約特典（R3）：「次やりたい」に保存していたイベントの対象期間に来訪したら、同じイベント・同じ年月につき 1 回
    const earlyItems = db.prepare(
      `SELECT i.id, i.title, i.month, i.start_date, i.end_date, i.early_coupon FROM seasonal_items i
       WHERE i.spot_id = ? AND i.early_coupon IS NOT NULL AND i.early_coupon <> ''
         AND EXISTS(SELECT 1 FROM wishes w WHERE w.user_id = ? AND w.seasonal_item_id = i.id AND w.created_at < ?)`,
    ).all(spot.id, userId, now);
    const hasEarly = db.prepare("SELECT 1 AS x FROM rewards WHERE user_id = ? AND kind = 'early' AND item_id = ? AND year_month = ?");
    for (const it of earlyItems) {
      if (!inEventWindow(it, date) || hasEarly.get(userId, it.id, ym)) continue;
      const title = `「${it.title}」早期予約の特典`;
      const r = db.prepare(
        `INSERT INTO rewards(user_id, kind, spot_id, route_id, stage, year_month, title, coupon, created_at, item_id)
         VALUES (?, 'early', ?, NULL, NULL, ?, ?, ?, ?, ?)`,
      ).run(userId, spot.id, ym, title, it.early_coupon, now, it.id);
      rewards.push({ id: Number(r.lastInsertRowid), kind: 'early', title, coupon: it.early_coupon });
      // 保存していた「次やりたい」は達成にする
      db.prepare('UPDATE wishes SET done_at = ? WHERE user_id = ? AND seasonal_item_id = ? AND done_at IS NULL').run(now, userId, it.id);
    }

    // イベント限定の特典（設計書 17.3）：対象期間の来訪で、同じイベント・同じ年月につき 1 回
    const evItems = db.prepare(
      `SELECT id, title, month, start_date, end_date, event_coupon FROM seasonal_items
       WHERE spot_id = ? AND event_coupon IS NOT NULL AND event_coupon <> ''`,
    ).all(spot.id);
    const hasEvent = db.prepare("SELECT 1 AS x FROM rewards WHERE user_id = ? AND kind = 'event' AND item_id = ? AND year_month = ?");
    for (const it of evItems) {
      if (!inEventWindow(it, date) || hasEvent.get(userId, it.id, ym)) continue;
      const title = `「${it.title}」の思い出`;
      const r = db.prepare(
        `INSERT INTO rewards(user_id, kind, spot_id, route_id, stage, year_month, title, coupon, created_at, item_id)
         VALUES (?, 'event', ?, NULL, NULL, ?, ?, ?, ?, ?)`,
      ).run(userId, spot.id, ym, title, it.event_coupon, now, it.id);
      rewards.push({ id: Number(r.lastInsertRowid), kind: 'event', title, coupon: it.event_coupon });
    }

    // 回遊判定（同じ月の中で全スポット訪問、1 ルート月 1 回まで）
    const completedRoutes = [];
    const routes = db.prepare(
      'SELECT r.id, r.name, r.route_coupon FROM routes r JOIN route_spots rs ON rs.route_id = r.id WHERE rs.spot_id = ? ORDER BY r.id',
    ).all(spot.id);
    for (const route of routes) {
      const p = routeProgress(db, userId, route.id, ym);
      if (p.total === 0 || p.visited < p.total) continue;
      const ins = db.prepare('INSERT OR IGNORE INTO route_completions(user_id, route_id, year_month, created_at) VALUES (?, ?, ?, ?)')
        .run(userId, route.id, ym, now);
      if (ins.changes === 0) continue; // この月は完了済み
      const [y, m] = ym.split('-');
      const title = `${route.name}をめぐった${y}年${Number(m)}月`;
      const r = insReward.run(userId, 'route', null, route.id, null, ym, title, route.route_coupon, now);
      rewards.push({ id: Number(r.lastInsertRowid), kind: 'route', title, coupon: route.route_coupon });
      completedRoutes.push({ id: route.id, name: route.name });
    }

    // 近くの次の一歩（R5）：このスポットを含むルートで、今月まだ訪れていないスポット（残り 2 か所以内のルート）
    const nextNearby = [];
    for (const route of routes) {
      const pr = routeProgress(db, userId, route.id, ym);
      const left = pr.spots.filter((s) => !s.visited);
      if (left.length && left.length <= 2) {
        for (const s of left) if (!nextNearby.some((x) => x.id === s.id)) nextNearby.push({ id: s.id, name: s.name, routeName: route.name, left: left.length });
      }
    }

    const completions = completionCount(db, userId);
    const rankAfter = appRank(completions, levels);
    return {
      spot: { id: spot.id, name: spot.name },
      visitDate: date,
      locationKnown: lat !== null && lng !== null,
      visits,
      stage,
      stageName: stage > 0 ? levels.stampStages[stage - 1].name : null,
      stageUp: stage > prevStage,
      rewards,
      completedRoutes,
      completions,
      rank: rankAfter,
      rankUp: rankAfter > rankBefore,
      rankName: rankAfter > 0 ? levels.appRanks[rankAfter - 1].name : null,
      seasonComplete,
      visitId: Number(visitId),
      nextNearby: nextNearby.slice(0, 3),
    };
  });
}

module.exports = { checkin, routeProgress, visitCount, completionCount };
