'use strict';
// イベントの開催状態（設計書 17.2）
const { isValidDate } = require('./dates');

const CATEGORIES = ['食', '体験', '景色', '買い物', '文化', 'その他'];

function dayDiff(a, b) {
  const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 864e5);
}

/**
 * @param item { month, start_date, end_date }
 * @param date 基準日 'YYYY-MM-DD'
 * @returns { key: 'ongoing'|'upcoming'|'off', label, days? }
 */
function eventStatus(item, date) {
  const start = item.start_date;
  if (start && isValidDate(start)) {
    const end = item.end_date && isValidDate(item.end_date) ? item.end_date : start;
    if (date >= start && date <= end) return { key: 'ongoing', label: '開催中' };
    if (date < start) {
      const days = dayDiff(date, start);
      return days <= 92 ? { key: 'upcoming', label: `あと${days}日で開始`, days } : { key: 'off', label: '季節外' };
    }
    return { key: 'off', label: '季節外' };
  }
  const m = Number(date.slice(5, 7));
  if (item.month === m) return { key: 'ongoing', label: '今月開催' };
  const ahead = (item.month - m + 12) % 12;
  if (ahead >= 1 && ahead <= 3) return { key: 'upcoming', label: `${ahead}か月後`, days: null };
  return { key: 'off', label: '季節外' };
}

/** 来訪日がイベントの対象期間か（開催日時があればその期間、なければその月） */
function inEventWindow(item, date) {
  if (item.start_date && isValidDate(item.start_date)) {
    const end = item.end_date && isValidDate(item.end_date) ? item.end_date : item.start_date;
    // 開催日時は年をまたいで毎年同じ日付で行う想定：月日で比べる
    const md = date.slice(5);
    const s = item.start_date.slice(5);
    const e = end.slice(5);
    return s <= e ? md >= s && md <= e : md >= s || md <= e;
  }
  return Number(date.slice(5, 7)) === item.month;
}

module.exports = { eventStatus, inEventWindow, CATEGORIES };
