'use strict';

/** 利用者に返してよいメッセージを持つエラー */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * すべての応答に付けるヘッダー。
 * 他のページへの埋め込みは禁止する。allowSameOriginEmbedding が true のときだけ、
 * 同じサーバーのページ（発表資料）への埋め込みを許可する（設計書 24 章）。
 */
function securityHeaders(allowSameOriginEmbedding = false) {
  const frameAncestors = allowSameOriginEmbedding ? "'self'" : "'none'";
  return {
    'Content-Security-Policy':
      `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors ${frameAncestors}; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': allowSameOriginEmbedding ? 'SAMEORIGIN' : 'DENY',
    'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
  };
}

function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(data);
}

const BODY_LIMIT = 10 * 1024;

/** JSON 本文を読み取る（上限 10KB） */
function readJson(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, '送信データが大きすぎます'));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') return resolve({});
      try {
        const v = JSON.parse(text);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
        resolve(v);
      } catch {
        reject(new HttpError(400, '送信データの形式が正しくありません'));
      }
    });
    req.on('error', () => {
      if (!done) { done = true; reject(new HttpError(400, '送信データを読み取れませんでした')); }
    });
  });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

module.exports = { HttpError, sendJson, readJson, parseCookies, securityHeaders };
