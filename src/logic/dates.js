'use strict';
// 日付はすべて日本時間の 'YYYY-MM-DD' 文字列で扱う（設計書 3 章）。

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});

function todayJst(now = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 実効日付：デモ用日付があればそれ、なければ今日 */
function effectiveDate(user, now = new Date()) {
  return user && user.demo_date && isValidDate(user.demo_date) ? user.demo_date : todayJst(now);
}

const yearMonth = (date) => date.slice(0, 7);
const monthOf = (date) => Number(date.slice(5, 7));

module.exports = { todayJst, isValidDate, effectiveDate, yearMonth, monthOf };
