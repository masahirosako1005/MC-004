'use strict';
// ログインの総当たり対策（S1）：メールアドレスと接続元ごとに、一定時間内の失敗回数を数える。
// メモリ上に持つ（サーバーを再起動すると消える。ローカルで動かすデモ用途では十分）。

function createLoginLimiter({ windowMinutes = 10, maxAttempts = 10 } = {}) {
  const windowMs = windowMinutes * 60e3;
  const fails = new Map(); // key → { count, first }

  function sweep(now) {
    if (fails.size < 1000) return;
    for (const [k, v] of fails) if (now - v.first > windowMs) fails.delete(k);
  }
  function keyOf(ip, email) { return `${ip}|${String(email || '').trim().toLowerCase()}`; }

  return {
    /** 試行してよいか。だめなら残り秒数を返す */
    check(ip, email, now = Date.now()) {
      sweep(now);
      const v = fails.get(keyOf(ip, email));
      if (!v || now - v.first > windowMs) return { ok: true };
      if (v.count >= maxAttempts) return { ok: false, retryAfterSec: Math.ceil((v.first + windowMs - now) / 1000) };
      return { ok: true };
    },
    fail(ip, email, now = Date.now()) {
      const k = keyOf(ip, email);
      const v = fails.get(k);
      if (!v || now - v.first > windowMs) fails.set(k, { count: 1, first: now });
      else v.count++;
    },
    succeed(ip, email) { fails.delete(keyOf(ip, email)); },
  };
}

module.exports = { createLoginLimiter };
