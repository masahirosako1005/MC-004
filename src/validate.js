'use strict';
const { HttpError } = require('./http-util');

const bad = (msg) => new HttpError(400, msg);

/** 文字列：前後の空白を除き、長さを検証する */
function str(v, { min = 0, max, label }) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${label}の形式が正しくありません`);
  const s = v.trim();
  if (s.length < min) throw bad(min === 1 ? `${label}を入力してください` : `${label}は${min}文字以上にしてください`);
  if (s.length > max) throw bad(`${label}は${max}文字以内にしてください`);
  return s;
}

function email(v) {
  const s = str(v, { min: 1, max: 254, label: 'メールアドレス' }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad('メールアドレスの形式が正しくありません');
  return s;
}

function password(v) {
  if (typeof v !== 'string') throw bad('パスワードを入力してください');
  if (v.length < 8) throw bad('パスワードは8文字以上にしてください');
  if (v.length > 72) throw bad('パスワードは72文字以内にしてください');
  return v;
}

function intIn(v, minV, maxV, label) {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < minV || n > maxV) throw bad(`${label}が正しくありません`);
  return n;
}

const id = (v, label = 'ID') => intIn(v, 1, Number.MAX_SAFE_INTEGER, label);
const month = (v) => intIn(v, 1, 12, '月');

/** 位置情報：範囲外・不正は「不明」(null) 扱い */
function location(lat, lng) {
  const ok = (x, lim) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= lim;
  if (ok(lat, 90) && ok(lng, 180)) return { lat, lng };
  return { lat: null, lng: null };
}

/** 任意の日付（空なら null） */
function optDate(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const { isValidDate } = require('./logic/dates');
  if (!isValidDate(v)) throw bad(`${label}の形式が正しくありません`);
  return v;
}

/** 任意の時刻 HH:MM（空なら null） */
function optTime(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad(`${label}の形式が正しくありません`);
  return v;
}

module.exports = { str, email, password, id, month, location, bad, optDate, optTime };
