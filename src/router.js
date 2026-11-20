'use strict';
// リクエストの振り分け：API と静的ファイル配信
const fs = require('fs');
const path = require('path');
const { HttpError, sendJson, readJson, parseCookies, securityHeaders } = require('./http-util');
const { matchRoute } = require('./api');
const auth = require('./auth');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(publicDir, pathname, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    rel = null;
  }
  if (rel === null || rel.includes('\0')) return notFound(res);
  if (rel === '/') rel = '/index.html';
  const root = path.resolve(publicDir);
  const file = path.resolve(root, '.' + path.posix.normalize(rel));
  // public/ の外は配信しない（パストラバーサル対策）
  if (file !== root && !file.startsWith(root + path.sep)) return notFound(res);
  const type = MIME[path.extname(file).toLowerCase()];
  if (!type) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

/** イベントの写真（設計書 17.4）：決まった形のファイル名だけを、アップロード用フォルダから配信する */
const UPLOAD_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
function serveUpload(uploadDir, pathname, res) {
  const m = /^\/uploads\/(item-\d+-[0-9a-f]{12}\.(jpg|png|webp))$/.exec(pathname);
  if (!m || !uploadDir) return notFound(res);
  fs.readFile(path.join(uploadDir, m[1]), (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'Content-Type': UPLOAD_TYPES[m[2]], 'Cache-Control': 'public, max-age=3600' });
    res.end(data);
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

/** 変更系リクエストの CSRF 対策：JSON であること、Origin が一致すること */
function checkWriteRequest(req) {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') throw new HttpError(415, 'リクエストの形式が正しくありません');
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) throw new HttpError(403, '許可されていない操作です');
}

function createHandler(ctx) {
  return async function handle(req, res) {
    // セキュリティ用のヘッダーは、どの応答にも必ず付ける
    const allowEmbedding = Boolean(ctx.appConfig && ctx.appConfig.allowSameOriginEmbedding);
    for (const [name, value] of Object.entries(securityHeaders(allowEmbedding))) res.setHeader(name, value);
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return notFound(res);
    }
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res);
      if (url.pathname.startsWith('/uploads/')) return serveUpload(ctx.uploadDir, url.pathname, res);
      return serveStatic(ctx.publicDir, url.pathname, res);
    }
    try {
      const { route, params, pathMatched } = matchRoute(req.method, url.pathname);
      if (!route) throw new HttpError(pathMatched ? 405 : 404, '見つかりません');
      const isWrite = req.method !== 'GET';
      if (isWrite) checkWriteRequest(req);
      const token = parseCookies(req.headers.cookie)[auth.COOKIE];
      const user = auth.userFromToken(ctx.db, token);
      if (route.needAuth && !user) throw new HttpError(401, 'ログインしてください');
      const body = isWrite ? await readJson(req, route.bodyLimit) : {};
      const out = await route.handler(ctx, { user, token, params, body, query: url.searchParams, ip: req.socket.remoteAddress || '', headers: req.headers });
      if (out.raw) {
        // 本人だけが見られる写真など（設計書 18.3）
        res.writeHead(200, { 'Content-Type': out.type, 'Cache-Control': 'private, no-store' });
        return res.end(out.raw);
      }
      sendJson(res, out.status || 200, out.body, out.headers);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      // 詳細はサーバーのログだけに出す
      console.error('[error]', req.method, url.pathname, e);
      sendJson(res, 500, { error: '時間をおいてもう一度お試しください' });
    }
  };
}

module.exports = { createHandler };
