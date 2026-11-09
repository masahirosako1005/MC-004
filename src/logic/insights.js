'use strict';
// 誘致を促進するための分析（要件 F-14、設計書 16 章）。集計値だけを返す。
const { todayJst } = require('./dates');
const { stampStage } = require('./levels');
const { itemStats, addMonths, groupCounts, bizSpotIds, inList } = require('./analytics');

const DORMANT_DAYS = 180;
const FORECAST_MONTHS = 6;
const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

function daysBefore(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

/** 再訪率・誘致率・特典の使用率（自店と地域で同じ定義） */
function coreRates(db, ids, period) {
  const P = [period.from, period.to];
  const vs = db.prepare(
    `SELECT DISTINCT user_id FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) BETWEEN ? AND ?`,
  ).all(...ids, ...P).map((r) => r.user_id);
  const totals = new Map(db.prepare(
    `SELECT user_id, COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)}) AND visit_date <= ? GROUP BY user_id`,
  ).all(...ids, `${period.to}-31`).map((r) => [r.user_id, r.c]));
  const repeaters = vs.filter((u) => (totals.get(u) || 0) >= 2).length;
  const items = db.prepare(`SELECT id FROM seasonal_items WHERE spot_id IN (${inList(ids)})`).all(...ids).map((r) => r.id);
  const st = itemStats(db, items, period);
  let saves = 0; let attracted = 0;
  for (const s of st.values()) { saves += s.saves; attracted += s.attracted; }
  const rw = db.prepare(
    `SELECT COUNT(*) AS issued, SUM(used_at IS NOT NULL) AS used FROM rewards WHERE kind = 'stamp' AND spot_id IN (${inList(ids)})
     AND COALESCE(year_month, substr(datetime(created_at, '+9 hours'), 1, 7)) BETWEEN ? AND ?`,
  ).get(...ids, ...P);
  return {
    repeatRate: rate(repeaters, vs.length),
    attractionRate: rate(attracted, saves),
    rewardUseRate: rate(rw.used || 0, rw.issued || 0),
  };
}

function insights(db, levels, bizId, period, now = new Date()) {
  const ids = bizSpotIds(db, bizId);
  const allIds = db.prepare('SELECT id FROM spots').all().map((r) => r.id);
  const P = [period.from, period.to];
  const today = todayJst(now);
  const thisYm = today.slice(0, 7);
  const spotName = new Map(db.prepare('SELECT id, name FROM spots').all().map((s) => [s.id, s.name]));

  const items = db.prepare(
    `SELECT i.id, i.spot_id, i.month, i.title FROM seasonal_items i WHERE i.spot_id IN (${inList(ids)}) ORDER BY i.month, i.id`,
  ).all(...ids);
  const allTime = itemStats(db, items.map((i) => i.id), null);
  const inPeriod = itemStats(db, items.map((i) => i.id), period);
  let bizSaves = 0; let bizAttracted = 0;
  for (const s of allTime.values()) { bizSaves += s.saves; bizAttracted += s.attracted; }
  const bizRate = bizSaves ? bizAttracted / bizSaves : 0;

  // 1. 予約状況（今月〜5 か月先）
  const activeSaves = db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM wishes WHERE seasonal_item_id = ? AND done_at IS NULL');
  const forecast = Array.from({ length: FORECAST_MONTHS }, (_, k) => {
    const ym = addMonths(thisYm, k);
    const m = Number(ym.slice(5, 7));
    const list = items.filter((i) => i.month === m).map((i) => {
      const s = allTime.get(i.id) || { saves: 0, attracted: 0 };
      const r = s.saves >= 5 ? s.attracted / s.saves : bizRate;
      const saving = activeSaves.get(i.id).c;
      return { id: i.id, title: i.title, spotName: spotName.get(i.spot_id), saving, rate: Math.round(r * 1000) / 10, expected: Math.round(saving * r) };
    });
    return { month: ym, items: list, saving: list.reduce((a, x) => a + x.saving, 0), expected: list.reduce((a, x) => a + x.expected, 0) };
  });

  // 2. あと 1 回で段階が上がる人
  const counts = db.prepare(
    `SELECT user_id, spot_id, COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)}) GROUP BY user_id, spot_id`,
  ).all(...ids);
  const nearNext = levels.stampStages.map((s, i) => ({ stage: i + 1, name: s.name, visits: s.visits, people: 0 }));
  const nearUsers = new Set();
  for (const r of counts) {
    const st = stampStage(r.c, levels);
    const next = levels.stampStages[st];
    if (next && next.visits - r.c === 1) { nearNext[st].people++; nearUsers.add(r.user_id); }
  }

  // 3. しばらく来ていない人
  const dormant = db.prepare(
    `SELECT COUNT(*) AS c FROM (SELECT user_id, COUNT(*) AS n, MAX(visit_date) AS last FROM visits
       WHERE spot_id IN (${inList(ids)}) GROUP BY user_id) WHERE n >= 2 AND last < ?`,
  ).get(...ids, daysBefore(today, DORMANT_DAYS)).c;

  // 4. 誘致のファネル（イベントごと）
  const funnel = items.map((i) => {
    const s = allTime.get(i.id) || { saves: 0 };
    const att = db.prepare(
      `SELECT v.user_id, MIN(v.visit_date) AS d FROM visits v
       WHERE v.spot_id = ? AND CAST(substr(v.visit_date, 6, 2) AS INTEGER) = ? AND substr(v.visit_date, 1, 7) BETWEEN ? AND ?
         AND EXISTS(SELECT 1 FROM wishes w WHERE w.seasonal_item_id = ? AND w.user_id = v.user_id)
       GROUP BY v.user_id`,
    ).all(i.spot_id, i.month, ...P, i.id);
    let used = 0; let revisit = 0;
    const usedQ = db.prepare("SELECT 1 AS x FROM rewards WHERE user_id = ? AND spot_id = ? AND kind = 'stamp' AND used_at IS NOT NULL LIMIT 1");
    const revQ = db.prepare('SELECT 1 AS x FROM visits WHERE user_id = ? AND spot_id = ? AND substr(visit_date, 1, 7) > ? LIMIT 1');
    for (const a of att) {
      if (usedQ.get(a.user_id, i.spot_id)) used++;
      if (revQ.get(a.user_id, i.spot_id, a.d.slice(0, 7))) revisit++;
    }
    return { id: i.id, month: i.month, title: i.title, saves: s.saves, attracted: att.length, used, revisit };
  });

  // 5. 前年同月との比較
  const pf = addMonths(period.from, -12);
  const pt = addMonths(period.to, -12);
  const monthCounts = (from, to) => new Map(db.prepare(
    `SELECT substr(visit_date, 1, 7) AS ym, COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)})
     AND substr(visit_date, 1, 7) BETWEEN ? AND ? GROUP BY ym`,
  ).all(...ids, from, to).map((r) => [r.ym, r.c]));
  const cur = monthCounts(period.from, period.to);
  const prev = monthCounts(pf, pt);
  const yoyMonthly = period.months.map((ym) => ({ month: ym, visits: cur.get(ym) || 0, prevVisits: prev.get(addMonths(ym, -12)) || 0 }));
  const curTotal = yoyMonthly.reduce((a, x) => a + x.visits, 0);
  const prevTotal = yoyMonthly.reduce((a, x) => a + x.prevVisits, 0);
  const yoy = { monthly: yoyMonthly, total: curTotal, prevTotal, changeRate: prevTotal ? rate(curTotal - prevTotal, prevTotal) : null };

  // 6. 一緒に訪れているスポット（同じ年月）
  const visitors = db.prepare(
    `SELECT COUNT(DISTINCT user_id) AS c FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) BETWEEN ? AND ?`,
  ).get(...ids, ...P).c;
  const co = db.prepare(
    `SELECT b.spot_id, COUNT(DISTINCT a.user_id) AS c FROM visits a
     JOIN visits b ON b.user_id = a.user_id AND substr(b.visit_date, 1, 7) = substr(a.visit_date, 1, 7)
       AND b.spot_id NOT IN (${inList(ids)})
     WHERE a.spot_id IN (${inList(ids)}) AND substr(a.visit_date, 1, 7) BETWEEN ? AND ?
     GROUP BY b.spot_id ORDER BY c DESC`,
  ).all(...ids, ...ids, ...P);
  const coVisits = { visitors, spots: co.map((r) => ({ id: r.spot_id, name: spotName.get(r.spot_id), people: r.c, rate: rate(r.c, visitors) })) };

  // 7. イベントごとの保存した人の属性
  const savers = db.prepare(
    'SELECT u.age_group, u.region FROM wishes w JOIN users u ON u.id = w.user_id WHERE w.seasonal_item_id = ? GROUP BY u.id',
  );
  const eventSavers = items.map((i) => {
    const rows = savers.all(i.id);
    return { id: i.id, month: i.month, title: i.title, total: rows.length, ageGroup: groupCounts(rows, 'age_group'), region: groupCounts(rows, 'region') };
  });

  // 8. 曜日 × 時間帯
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  const hv = db.prepare(
    `SELECT visit_date, created_at FROM visits WHERE spot_id IN (${inList(ids)}) AND substr(visit_date, 1, 7) BETWEEN ? AND ?`,
  ).all(...ids, ...P);
  for (const v of hv) {
    const [y, m, d] = v.visit_date.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const hr = (new Date(v.created_at).getUTCHours() + 9) % 24;
    heatmap[wd][hr]++;
  }

  // 9. 地域全体との比較（地域＝各事業者の値の平均。自店と同じ定義でそろえる）
  const bizIds = db.prepare('SELECT id FROM businesses').all().map((b) => b.id);
  const each = bizIds.map((b) => coreRates(db, bizSpotIds(db, b), period));
  const avgOf = (k) => (each.length ? Math.round((each.reduce((a, x) => a + x[k], 0) / each.length) * 10) / 10 : 0);
  const regional = {
    biz: coreRates(db, ids, period),
    region: { repeatRate: avgOf('repeatRate'), attractionRate: avgOf('attractionRate'), rewardUseRate: avgOf('rewardUseRate') },
  };
  void allIds;

  // 11. 発信カレンダー（1〜12 月）
  const monthOcc = Array(13).fill(0);
  for (const ym of period.months) monthOcc[Number(ym.slice(5, 7))]++;
  const calVisits = Array(13).fill(0);
  for (const [ym, c] of cur) calVisits[Number(ym.slice(5, 7))] += c;
  const calendar = Array.from({ length: 12 }, (_, k) => {
    const m = k + 1;
    return {
      month: m,
      events: items.filter((i) => i.month === m).length,
      avgVisits: monthOcc[m] ? Math.round(calVisits[m] / monthOcc[m]) : null,
    };
  });

  const result = {
    forecast, nearNext, nearTotal: nearUsers.size, dormant: { people: dormant, days: DORMANT_DAYS },
    funnel, yoy, coVisits, eventSavers, heatmap, regional, calendar,
  };
  result.cards = cardsFor(result, inPeriod, items);
  return result;
}

/** 10. 気づきと次の一手（決まりごと。設計書 16.2） */
function cardsFor(r, inPeriod, items) {
  const cards = [];
  const ymLabel = (ym) => `${Number(ym.slice(5, 7))}月`;

  // 来月以降に保存中が多いイベント（近い順に最大 2 件）
  let forecastCards = 0;
  for (const f of r.forecast.slice(1)) {
    for (const it of f.items) {
      if (it.saving >= 10 && forecastCards < 2) {
        forecastCards++;
        cards.push({
          score: 90 + it.saving / 100, level: 'chance', icon: '📅',
          title: `${ymLabel(f.month)}の「${it.title}」を ${it.saving} 人が保存中`,
          body: `これまでの誘致率（${it.rate}%）から、約 ${it.expected} 人の来訪が見込めます。開催前にお知らせを送ると、来訪につながりやすくなります。`,
          action: { type: 'notice', itemId: it.id, label: '保存した人にお知らせする' },
        });
      }
    }
  }
  // 保存の割に誘致率が低い
  for (const i of items) {
    const s = inPeriod.get(i.id);
    if (!s || s.saves < 10) continue;
    const rr = s.saves ? (s.attracted / s.saves) * 100 : 0;
    if (rr + 10 <= r.regional.region.attractionRate) {
      cards.push({
        score: 80, level: 'warn', icon: '⚠️',
        title: `「${i.title}」は保存の割に来訪が少なめ`,
        body: `保存 ${s.saves} 人のうち来訪は ${s.attracted} 人（${Math.round(rr)}%）。地域平均の誘致率 ${r.regional.region.attractionRate}% を下回っています。開催日や内容を、保存した人に伝えてみましょう。`,
        action: { type: 'notice', itemId: i.id, label: '保存した人にお知らせする' },
      });
    }
  }
  // 発信がなく来訪も少ない月（最も少ない 1 か月だけ）
  const known = r.calendar.filter((c) => c.avgVisits !== null);
  const avg = known.length ? known.reduce((a, c) => a + c.avgVisits, 0) / known.length : 0;
  const quiet = r.calendar
    .filter((c) => c.events === 0 && c.avgVisits !== null && c.avgVisits < avg * 0.8)
    .sort((a, b) => a.avgVisits - b.avgVisits)
    .slice(0, 1);
  for (const c of quiet) {
    {
      cards.push({
        score: 70 - c.avgVisits / 1000, level: 'idea', icon: '💡',
        title: `${c.month}月は発信がなく、来訪も少なめです`,
        body: `${c.month}月の平均来訪は ${c.avgVisits} 回（月平均 ${Math.round(avg)} 回）。季節のイベントを発信して、来る理由をつくりましょう。`,
        action: { type: 'post', month: c.month, label: `${c.month}月のイベントを発信する` },
      });
    }
  }
  // 段階アップ間近（初回→2 回目は除き、3 段階目以上が対象）
  const upper = r.nearNext.filter((n) => n.stage >= 3);
  const upperTotal = upper.reduce((a, n) => a + n.people, 0);
  if (upperTotal >= 10) {
    const top = [...upper].sort((a, b) => b.people - a.people)[0];
    cards.push({
      score: 60, level: 'chance', icon: '🌸',
      title: `あと 1 回で「${upper.map((n) => n.name).join('・')}」に上がる人が ${upperTotal} 人`,
      body: `とくに「${top.name}」まであと 1 回の人が ${top.people} 人います。次の来訪で特典がもらえることを伝える企画が効果的です。`,
      action: { type: 'notice', target: 'near', label: 'この人たちにお知らせする' },
    });
  }
  // しばらく来ていない常連
  if (r.dormant.people >= 20) {
    cards.push({
      score: 55, level: 'warn', icon: '🕰️',
      title: `しばらく来ていない常連が ${r.dormant.people} 人`,
      body: `2 回以上来てくれたのに、${r.dormant.days} 日以上来ていない人です。「おかえりなさい」企画で、再訪のきっかけをつくりましょう。`,
      action: { type: 'notice', target: 'dormant', label: 'この人たちにお知らせする' },
    });
  }
  // 連携先の候補
  const partner = r.coVisits.spots[0];
  if (partner && partner.rate >= 25) {
    cards.push({
      score: 50, level: 'idea', icon: '🤝',
      title: `来訪者の ${partner.rate}% が同じ月に「${partner.name}」にも訪問`,
      body: 'セット特典や共同のイベントなど、連携企画で回遊をさらに後押しできます。',
      action: { type: 'post', label: '連携イベントを発信する' },
    });
  }
  // 前年比
  if (r.yoy.changeRate !== null && r.yoy.changeRate <= -10) {
    cards.push({ score: 75, level: 'warn', icon: '📉', title: `来訪が前年同期より ${Math.abs(r.yoy.changeRate)}% 減少`, body: '減った月を「来訪」の前年比で確かめ、その月の発信を見直しましょう。', action: null });
  } else if (r.yoy.changeRate !== null && r.yoy.changeRate >= 10) {
    cards.push({ score: 40, level: 'good', icon: '📈', title: `来訪が前年同期より ${r.yoy.changeRate}% 増加`, body: '伸びた月のイベントは、来年も続ける候補です。', action: null });
  }
  return cards.sort((a, b) => b.score - a.score).slice(0, 6).map(({ score, ...c }) => c);
}

/** しばらく来ていない常連（通算 2 回以上・最後の来訪が 180 日以上前）の利用者 ID */
function dormantUserIds(db, ids, today) {
  return db.prepare(
    `SELECT user_id FROM (SELECT user_id, COUNT(*) AS n, MAX(visit_date) AS last FROM visits
       WHERE spot_id IN (${inList(ids)}) GROUP BY user_id) WHERE n >= 2 AND last < ?`,
  ).all(...ids, daysBefore(today, DORMANT_DAYS)).map((r) => r.user_id);
}

/** あと 1 回で次の段階に上がる利用者 ID（どれか 1 つのスポットで該当すれば対象） */
function nearUserIds(db, levels, ids) {
  const out = new Set();
  const rows = db.prepare(
    `SELECT user_id, COUNT(*) AS c FROM visits WHERE spot_id IN (${inList(ids)}) GROUP BY user_id, spot_id`,
  ).all(...ids);
  for (const r of rows) {
    const next = levels.stampStages[stampStage(r.c, levels)];
    if (next && next.visits - r.c === 1 && r.c >= 2) out.add(r.user_id); // 初回→2 回目は対象外（設計書 16.2 と同じ）
  }
  return [...out];
}

module.exports = { insights, dormantUserIds, nearUserIds, DORMANT_DAYS };
