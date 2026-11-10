'use strict';
// 利用者側のブラッシュアップ（要件 F-17、設計書 18 章）の判定
const crypto = require('crypto');
const { stampStage } = require('./levels');
const { addMonths } = require('./analytics');
const { eventStatus } = require('./eventStatus');

const SEASONS = ['spring', 'summer', 'autumn', 'winter'];
const SEASON_LABEL = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
const REWARD_VALID_MONTHS = 3;

function seasonOf(month) {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

/** スポットごとに来訪した季節 */
function seasonsBySpot(db, userId) {
  const m = new Map();
  for (const r of db.prepare('SELECT DISTINCT spot_id, CAST(substr(visit_date, 6, 2) AS INTEGER) AS mo FROM visits WHERE user_id = ?').all(userId)) {
    if (!m.has(r.spot_id)) m.set(r.spot_id, new Set());
    m.get(r.spot_id).add(seasonOf(r.mo));
  }
  return m;
}

/** 特典の有効期限：獲得した年月の 3 か月後の月末 */
function rewardExpiry(r) {
  const ym = r.year_month || new Date(new Date(r.created_at).getTime() + 9 * 3600e3).toISOString().slice(0, 7);
  const end = addMonths(ym, REWARD_VALID_MONTHS);
  const [y, m] = end.split('-').map(Number);
  return `${end}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** 確認番号：特典 ID から作る 6 文字（同じ特典はいつも同じ） */
function confirmCode(id) {
  const h = crypto.createHash('sha256').update(`reward:${id}`).digest();
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(h.subarray(0, 6), (b) => A[b % A.length]).join('');
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** あなたの次の一歩（設計書 18.2） */
function nextSteps(db, levels, user, date) {
  const out = [];
  const ym = date.slice(0, 7);

  // ① 期限が近い特典
  const rewards = db.prepare('SELECT id, title, coupon, year_month, created_at FROM rewards WHERE user_id = ? AND used_at IS NULL').all(user.id);
  const soon = rewards.map((r) => ({ ...r, exp: rewardExpiry(r) })).filter((r) => r.exp >= date && daysBetween(date, r.exp) <= 14)
    .sort((a, b) => a.exp.localeCompare(b.exp));
  if (soon.length) {
    out.push({
      score: 100, icon: '⏳', link: '#/rewards',
      title: `期限が近い特典が ${soon.length} 件あります`,
      body: `「${soon[0].coupon}」は ${soon[0].exp.slice(5).replace('-', '/')} まで。お店で見せて使いましょう。`,
    });
  }

  // ①' 来訪予定日（R1）：予定が近い順に 1 件（過ぎた予定も 7 日以内なら出す）
  const planned = db.prepare(
    `SELECT w.planned_date, w.spot_id, s.name AS spot_name, i.title FROM wishes w JOIN spots s ON s.id = w.spot_id
     LEFT JOIN seasonal_items i ON i.id = w.seasonal_item_id
     WHERE w.user_id = ? AND w.done_at IS NULL AND w.planned_date IS NOT NULL ORDER BY w.planned_date LIMIT 5`,
  ).all(user.id).filter((w) => daysBetween(date, w.planned_date) >= -7);
  if (planned.length) {
    const w = planned[0];
    const d = daysBetween(date, w.planned_date);
    out.push({
      score: 95, icon: '📆', link: `#/spot/${w.spot_id}`,
      title: d > 0 ? `N西まで、あと ${d} 日` : d === 0 ? '今日は N西へ行く日です' : `予定日から ${-d} 日たちました`,
      body: `${w.spot_name}で「${w.title || '次やりたい'}」。${d > 0 ? '楽しみにお待ちください。' : d === 0 ? '足あとを残して、思い出も残しましょう。' : '予定を変えるときは、パスポートの「次やりたい」から。'}`,
    });
  }

  // ② 保存したイベントが開催中／まもなく開始
  const wishes = db.prepare(
    `SELECT i.id, i.title, i.month, i.start_date, i.end_date, i.spot_id, s.name AS spot_name FROM wishes w
     JOIN seasonal_items i ON i.id = w.seasonal_item_id JOIN spots s ON s.id = i.spot_id
     WHERE w.user_id = ? AND w.done_at IS NULL`,
  ).all(user.id);
  for (const w of wishes) {
    const st = eventStatus(w, date);
    if (st.key === 'ongoing' || (st.key === 'upcoming' && st.days !== null && st.days !== undefined && st.days <= 14)) {
      out.push({
        score: st.key === 'ongoing' ? 90 : 85, icon: '🎐', link: `#/spot/${w.spot_id}`,
        title: st.key === 'ongoing' ? `保存した「${w.title}」が開催中です` : `保存した「${w.title}」まであと ${st.days} 日`,
        body: `${w.spot_name}へ。かなえたら「次やりたい」を達成にしましょう。`,
      });
    }
  }

  // ③ 今月あと 1 か所でルート制覇
  const routes = db.prepare('SELECT id, name FROM routes ORDER BY id').all();
  for (const r of routes) {
    const spots = db.prepare(
      `SELECT s.id, s.name, EXISTS(SELECT 1 FROM visits v WHERE v.user_id = ? AND v.spot_id = s.id AND substr(v.visit_date, 1, 7) = ?) AS done
       FROM route_spots rs JOIN spots s ON s.id = rs.spot_id WHERE rs.route_id = ?`,
    ).all(user.id, ym, r.id);
    const done = db.prepare('SELECT 1 AS x FROM route_completions WHERE user_id = ? AND route_id = ? AND year_month = ?').get(user.id, r.id, ym);
    const left = spots.filter((s) => !s.done);
    if (!done && left.length === 1 && spots.length > 1) {
      out.push({
        score: 80, icon: '🧭', link: `#/spot/${left[0].id}`,
        title: `「${r.name}」は今月あと 1 か所でひとめぐり`,
        body: `残りは ${left[0].name}。今月中に寄り道すると、ひとめぐりのごほうびがもらえます。`,
      });
    }
  }

  // ④ あと 1 回で段階アップ（2 回目以上）
  const counts = db.prepare(
    'SELECT v.spot_id, s.name, COUNT(*) AS c FROM visits v JOIN spots s ON s.id = v.spot_id WHERE v.user_id = ? GROUP BY v.spot_id',
  ).all(user.id);
  // 似た提案が並ばないよう、いちばん上の段階に近いもの 1 件だけ
  const near = counts
    .map((c) => ({ c, next: levels.stampStages[stampStage(c.c, levels)] }))
    .filter(({ c, next }) => c.c >= 2 && next && next.visits - c.c === 1)
    .sort((a, b) => b.next.visits - a.next.visits)
    .slice(0, 1);
  for (const { c, next } of near) {
    {
      out.push({
        score: 70 + next.visits / 100, icon: '🌸', link: `#/spot/${c.spot_id}`,
        title: `${c.name}は、あと 1 回で「${next.name}」`,
        body: '次に来たとき、スタンプが育って特典がもらえます。',
      });
    }
  }

  // ⑤ 四季コンプリートまであと 1 季節
  const names = new Map(counts.map((c) => [c.spot_id, c.name]));
  for (const [spotId, set] of seasonsBySpot(db, user.id)) {
    if (set.size === 3) {
      const missing = SEASONS.find((s) => !set.has(s));
      out.push({
        score: 60, icon: '🍁', link: `#/spot/${spotId}`,
        title: `${names.get(spotId)}の四季まで、あと「${SEASON_LABEL[missing]}」`,
        body: `${SEASON_LABEL[missing]}に訪れると、四季コンプリートの称号と特典がもらえます。`,
      });
    }
  }

  // ⑥ フォロー中のスポットの新着イベント（フォローした後に発信され、30 日以内のもの）
  const since = new Date(Date.parse(`${date}T00:00:00+09:00`) - 30 * 864e5).toISOString();
  const news = db.prepare(
    `SELECT i.id, i.title, i.spot_id, s.name FROM follows f JOIN seasonal_items i ON i.spot_id = f.spot_id JOIN spots s ON s.id = i.spot_id
     WHERE f.user_id = ? AND i.created_at >= ? AND i.created_at >= f.created_at ORDER BY i.created_at DESC LIMIT 2`,
  ).all(user.id, since);
  for (const n of news) {
    out.push({ score: 50, icon: '🆕', link: `#/spot/${n.spot_id}`, title: `フォロー中の${n.name}に新しいイベント`, body: `「${n.title}」が発信されました。` });
  }

  return out.sort((a, b) => b.score - a.score).slice(0, 5).map(({ score, ...x }) => x);
}

/** 年間ふりかえり */
function review(db, levels, userId, year) {
  const Y = String(year);
  const vs = db.prepare(
    `SELECT v.spot_id, v.visit_date, s.name FROM visits v JOIN spots s ON s.id = v.spot_id
     WHERE v.user_id = ? AND substr(v.visit_date, 1, 4) = ? ORDER BY v.visit_date`,
  ).all(userId, Y);
  const bySpot = new Map();
  for (const v of vs) bySpot.set(v.spot_id, { name: v.name, n: (bySpot.get(v.spot_id)?.n || 0) + 1 });
  const fav = [...bySpot.values()].sort((a, b) => b.n - a.n)[0] || null;
  const seasons = [...new Set(vs.map((v) => seasonOf(Number(v.visit_date.slice(5, 7)))))];
  const months = new Set(vs.map((v) => v.visit_date.slice(0, 7))).size;
  const titles = db.prepare(
    `SELECT title, kind FROM rewards WHERE user_id = ? AND COALESCE(year_month, substr(created_at, 1, 7)) LIKE ? ORDER BY id`,
  ).all(userId, `${Y}-%`);
  const laps = db.prepare('SELECT COUNT(*) AS c FROM route_completions WHERE user_id = ? AND year_month LIKE ?').get(userId, `${Y}-%`).c;
  const totalSpots = db.prepare('SELECT COUNT(*) AS c FROM spots').get().c;
  return {
    year: Number(Y),
    visits: vs.length,
    spots: bySpot.size,
    totalSpots,
    favorite: fav ? { name: fav.name, visits: fav.n } : null,
    seasons: SEASONS.filter((s) => seasons.includes(s)).map((s) => SEASON_LABEL[s]),
    activeMonths: months,
    firstVisit: vs[0] ? vs[0].visit_date : null,
    lastVisit: vs.length ? vs[vs.length - 1].visit_date : null,
    titles: titles.map((t) => t.title),
    laps,
  };
}

/** 1 年前（と 2 年前）の今日の前後 3 日の来訪（R8） */
function anniversary(db, userId, date) {
  const out = [];
  for (const years of [1, 2]) {
    const [y, m, d] = date.split('-').map(Number);
    const center = new Date(Date.UTC(y - years, m - 1, d));
    const c = center.toISOString().slice(0, 10);
    const from = new Date(center.getTime() - 3 * 864e5).toISOString().slice(0, 10);
    const to = new Date(center.getTime() + 3 * 864e5).toISOString().slice(0, 10);
    const rows = db.prepare(
      `SELECT v.id, v.visit_date, v.spot_id, s.name AS spot_name, mm.memo, mm.image IS NOT NULL AS has_photo
       FROM visits v JOIN spots s ON s.id = v.spot_id LEFT JOIN visit_memories mm ON mm.visit_id = v.id
       WHERE v.user_id = ? AND v.visit_date BETWEEN ? AND ? ORDER BY ABS(julianday(v.visit_date) - julianday(?)) LIMIT 2`,
    ).all(userId, from, to, c);
    for (const r of rows) out.push({ yearsAgo: years, visitId: r.id, date: r.visit_date, spotId: r.spot_id, spotName: r.spot_name, memo: r.memo, hasPhoto: r.has_photo === 1 });
  }
  return out;
}

module.exports = { seasonOf, seasonsBySpot, rewardExpiry, confirmCode, nextSteps, review, anniversary, SEASONS, SEASON_LABEL, REWARD_VALID_MONTHS };
