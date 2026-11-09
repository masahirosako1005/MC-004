'use strict';
// 事業者向けの集計（要件 F-12・F-13、設計書 15.3）。事業者には集計値だけを返す。
const { HttpError } = require('../http-util');
const { todayJst } = require('./dates');
const { stampStage } = require('./levels');

const SMALL_GROUP = 3; // これ未満の人数の属性区分は「その他」にまとめる
const MAX_MONTHS = 36;

const ymRe = /^\d{4}-(0[1-9]|1[0-2])$/;
function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
function monthsBetween(from, to) {
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  return (y2 * 12 + m2) - (y1 * 12 + m1) + 1;
}

/** 期間の決定。省略時は直近 12 か月（実際の今月まで） */
function resolvePeriod(fromRaw, toRaw, now) {
  const thisMonth = todayJst(now).slice(0, 7);
  const to = toRaw || thisMonth;
  const from = fromRaw || addMonths(to, -11);
  if (!ymRe.test(from) || !ymRe.test(to)) throw new HttpError(400, '期間の形式が正しくありません（YYYY-MM）');
  const n = monthsBetween(from, to);
  if (n < 1) throw new HttpError(400, '開始月は終了月より前にしてください');
  if (n > MAX_MONTHS) throw new HttpError(400, `期間は${MAX_MONTHS}か月以内にしてください`);
  const months = Array.from({ length: n }, (_, i) => addMonths(from, i));
  return { from, to, months };
}

function bizSpotIds(db, bizId) {
  return db.prepare('SELECT id FROM spots WHERE business_id = ? ORDER BY id').all(bizId).map((r) => r.id);
}

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';

/** 発信中のイベントの実績（全期間）：保存数・かなえた数・訪問数・誘致数 */
function itemStats(db, itemIds, period) {
  const out = new Map();
  if (!itemIds.length) return out;
  const pf = period ? 'AND substr(v.visit_date, 1, 7) BETWEEN ? AND ?' : '';
  const pargs = period ? [period.from, period.to] : [];
  const rows = db.prepare(
    `SELECT i.id,
       (SELECT COUNT(DISTINCT w.user_id) FROM wishes w WHERE w.seasonal_item_id = i.id) AS saves,
       (SELECT COUNT(DISTINCT w.user_id) FROM wishes w WHERE w.seasonal_item_id = i.id AND w.done_at IS NOT NULL) AS done,
       (SELECT COUNT(*) FROM visits v WHERE v.spot_id = i.spot_id
          AND CAST(substr(v.visit_date, 6, 2) AS INTEGER) = i.month ${pf}) AS visits,
       (SELECT COUNT(DISTINCT v.user_id) FROM visits v WHERE v.spot_id = i.spot_id
          AND CAST(substr(v.visit_date, 6, 2) AS INTEGER) = i.month ${pf}
          AND EXISTS(SELECT 1 FROM wishes w WHERE w.seasonal_item_id = i.id AND w.user_id = v.user_id)) AS attracted
     FROM seasonal_items i WHERE i.id IN (${inList(itemIds)})`,
  ).all(...pargs, ...pargs, ...itemIds);
  for (const r of rows) out.set(r.id, { saves: r.saves, done: r.done, visits: r.visits, attracted: r.attracted });
  return out;
}

/** 属性の人数（少人数の区分は「その他」にまとめる） */
function groupCounts(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key] || '未登録';
    m.set(k, (m.get(k) || 0) + 1);
  }
  // 少人数の区分と、元から「その他」という値の区分は、1 つの「その他」にまとめる
  let other = 0;
  const list = [];
  for (const [label, count] of m) {
    if (label === 'その他' || (count < SMALL_GROUP && label !== '未登録')) other += count;
    else list.push({ label, count });
  }
  list.sort((a, b) => b.count - a.count);
  if (other > 0) list.push({ label: 'その他', count: other });
  return list;
}

function dashboard(db, levels, bizId, period) {
  const ids = bizSpotIds(db, bizId);
  const P = [period.from, period.to];
  const inSpots = `spot_id IN (${inList(ids)})`;
  const inPeriod = 'substr(visit_date, 1, 7) BETWEEN ? AND ?';
  const periodEnd = `${period.to}-31`;

  // 期間内の来訪
  const visits = db.prepare(
    `SELECT user_id, spot_id, visit_date, created_at FROM visits WHERE ${inSpots} AND ${inPeriod}`,
  ).all(...ids, ...P);

  // 1 人ごとの、自店スポットへの初来訪日と通算来訪数（期間の終わりまで）
  const perUser = new Map(db.prepare(
    `SELECT user_id, MIN(visit_date) AS first, COUNT(*) AS total FROM visits
     WHERE ${inSpots} AND visit_date <= ? GROUP BY user_id`,
  ).all(...ids, periodEnd).map((r) => [r.user_id, r]));
  // スポットごとの初来訪（来訪の内訳：初回／再訪）
  const firstBySpot = new Map(db.prepare(
    `SELECT user_id, spot_id, MIN(visit_date) AS first FROM visits WHERE ${inSpots} GROUP BY user_id, spot_id`,
  ).all(...ids).map((r) => [`${r.user_id}:${r.spot_id}`, r.first]));

  const visitorIds = [...new Set(visits.map((v) => v.user_id))];
  const newVisitors = visitorIds.filter((u) => {
    const f = perUser.get(u)?.first;
    return f && f.slice(0, 7) >= period.from && f.slice(0, 7) <= period.to;
  }).length;
  const repeaters = visitorIds.filter((u) => (perUser.get(u)?.total || 0) >= 2).length;

  // 月別
  const monthly = period.months.map((ym) => ({ month: ym, visits: 0, visitors: new Set(), firstVisits: 0 }));
  const mIndex = new Map(monthly.map((m, i) => [m.month, i]));
  const weekday = Array(7).fill(0);
  const hour = Array(24).fill(0);
  let firstVisits = 0;
  for (const v of visits) {
    const m = monthly[mIndex.get(v.visit_date.slice(0, 7))];
    const isFirst = firstBySpot.get(`${v.user_id}:${v.spot_id}`) === v.visit_date;
    if (m) { m.visits++; m.visitors.add(v.user_id); if (isFirst) m.firstVisits++; }
    if (isFirst) firstVisits++;
    const [y, mo, d] = v.visit_date.split('-').map(Number);
    weekday[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]++;
    const hJst = (new Date(v.created_at).getUTCHours() + 9) % 24;
    if (Number.isInteger(hJst)) hour[hJst]++;
  }

  // 来訪回数ごとの人数（スタンプ段階）
  const stages = levels.stampStages.map((s, i) => ({ stage: i + 1, name: s.name, minVisits: s.visits, people: 0 }));
  for (const u of visitorIds) {
    const st = stampStage(perUser.get(u)?.total || 0, levels);
    if (st > 0) stages[st - 1].people++;
  }

  // 属性
  const attrRows = visitorIds.length
    ? db.prepare(`SELECT gender, age_group, region FROM users WHERE id IN (${inList(visitorIds)})`).all(...visitorIds)
    : [];

  // イベント別（期間内の来訪で数える）
  const items = db.prepare(
    `SELECT i.id, i.month, i.title, i.is_limited, i.category, s.name AS spot_name FROM seasonal_items i JOIN spots s ON s.id = i.spot_id
     WHERE i.spot_id IN (${inList(ids)}) ORDER BY i.month, i.id`,
  ).all(...ids);
  const st = itemStats(db, items.map((i) => i.id), period);
  const events = items.map((i) => ({
    id: i.id, month: i.month, title: i.title, isLimited: i.is_limited === 1, category: i.category, spotName: i.spot_name, ...st.get(i.id),
  }));

  // 特典（自店スポットの再訪ボーナス。獲得した来訪の年月で期間判定。古い行は発行日時の年月）
  const rw = db.prepare(
    `SELECT COUNT(*) AS issued, SUM(used_at IS NOT NULL) AS used FROM rewards
     WHERE kind = 'stamp' AND ${inSpots}
       AND COALESCE(year_month, substr(datetime(created_at, '+9 hours'), 1, 7)) BETWEEN ? AND ?`,
  ).get(...ids, ...P);
  const legacy = db.prepare(
    `SELECT substr(datetime(awarded_at, '+9 hours'), 1, 7) AS ym, COUNT(*) AS c FROM legacy_rewards
     WHERE substr(datetime(awarded_at, '+9 hours'), 1, 7) BETWEEN ? AND ? GROUP BY ym`,
  ).all(...P);
  const legacyMap = new Map(legacy.map((r) => [r.ym, r.c]));

  // 回遊：自店スポットを含むルートの、期間内の制覇数
  const routes = db.prepare(
    `SELECT r.id, r.name,
       (SELECT COUNT(*) FROM route_completions c WHERE c.route_id = r.id AND c.year_month BETWEEN ? AND ?) AS completions,
       (SELECT COUNT(DISTINCT c.user_id) FROM route_completions c WHERE c.route_id = r.id AND c.year_month BETWEEN ? AND ?) AS people
     FROM routes r WHERE EXISTS(SELECT 1 FROM route_spots rs WHERE rs.route_id = r.id AND rs.spot_id IN (${inList(ids)}))
     ORDER BY r.id`,
  ).all(...P, ...P, ...ids);

  const issued = rw.issued || 0;
  const used = rw.used || 0;
  return {
    period: { from: period.from, to: period.to },
    summary: {
      visits: visits.length,
      visitors: visitorIds.length,
      newVisitors,
      repeatRate: visitorIds.length ? Math.round((repeaters / visitorIds.length) * 1000) / 10 : 0,
      firstVisits,
      repeatVisits: visits.length - firstVisits,
    },
    monthly: monthly.map((m) => ({ month: m.month, visits: m.visits, visitors: m.visitors.size, firstVisits: m.firstVisits })),
    stages,
    weekday,
    hour,
    attributes: {
      gender: groupCounts(attrRows, 'gender'),
      ageGroup: groupCounts(attrRows, 'age_group'),
      region: groupCounts(attrRows, 'region'),
    },
    events,
    rewards: { issued, used, useRate: issued ? Math.round((used / issued) * 1000) / 10 : 0 },
    legacyRewards: period.months.map((ym) => ({ month: ym, count: legacyMap.get(ym) || 0 })),
    routes,
  };
}

module.exports = { resolvePeriod, dashboard, itemStats, addMonths, groupCounts, bizSpotIds, inList, SMALL_GROUP };
