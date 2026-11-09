// 旅の続きパスポート — サーバー起動（Node.js 標準モジュールと node:sqlite のみ使用）
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { openDb, seedIfEmpty, importActivityIfMissing, generateImportedRewards } = require('./src/db');
const { loadLevels } = require('./src/logic/levels');
const { createHandler } = require('./src/router');
const { applyDemoExtras } = require('./src/demoExtras');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1'; // PC からのみ接続（設計書 1 章）
const ROOT = __dirname;
// DB_FILE 環境変数で別のデータベースを使える（確認用。省略時は data/app.db）
const DB_FILE = process.env.DB_FILE ? path.resolve(process.env.DB_FILE) : path.join(ROOT, 'data', 'app.db');
const SEED_FILE = path.join(ROOT, 'data', 'seed.json');
const ACTIVITY_FILE = path.join(ROOT, 'data', 'sample-activity.json');
const DEMO_ACTIVITY_FILE = path.join(ROOT, 'data', 'demo-activity.json');
const DEMO_EXTRAS_FILE = path.join(ROOT, 'data', 'demo-extras.json');
// イベントの写真の保存先：data/app.db なら data/uploads、別の DB（確認用など）なら <名前>-uploads
const DB_BASE = path.basename(DB_FILE, path.extname(DB_FILE));
const UPLOAD_DIR = path.join(path.dirname(DB_FILE), DB_BASE === 'app' ? 'uploads' : `${DB_BASE}-uploads`);
const LEVELS_FILE = path.join(ROOT, 'config', 'levels.json');

function main() {
  const resetOnly = process.argv.includes('--reset-only');
  if (resetOnly) {
    try {
      for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) fs.rmSync(f, { force: true });
      fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EBUSY') {
        console.error('データベースを作り直せません：サーバーが起動中です。サーバーを Ctrl+C で止めてから実行してください。');
        process.exit(1);
      }
      throw e;
    }
  }

  let levels;
  try {
    levels = loadLevels(LEVELS_FILE);
  } catch (e) {
    console.error(`起動できません：${e.message}`);
    process.exit(1);
  }

  const db = openDb(DB_FILE);
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  if (seedIfEmpty(db, seed)) console.log('初期データを投入しました');
  // 過去の活動データ：サンプルデータ由来 → デモ用の架空データ の順に取り込み、特典を再現する
  const sources = [[ACTIVITY_FILE, 'サンプルデータ'], [DEMO_ACTIVITY_FILE, 'デモ用の架空データ']];
  for (const [file, label] of sources) {
    if (!fs.existsSync(file)) continue;
    const activity = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (importActivityIfMissing(db, activity)) console.log(`過去の活動データ（${label}）を取り込みました`);
  }
  const rewards = generateImportedRewards(db, levels);
  if (rewards > 0) console.log(`過去の活動データの特典を再現しました（${rewards}件）`);
  // デモ用の追加データ（架空）：イベントの詳細・写真、利用者の声、デモ利用者の履歴、お知らせ
  if (fs.existsSync(DEMO_EXTRAS_FILE)) {
    const extras = JSON.parse(fs.readFileSync(DEMO_EXTRAS_FILE, 'utf8'));
    if (applyDemoExtras(db, levels, extras, { uploadDir: UPLOAD_DIR, demoEmail: seed.demoUser && seed.demoUser.email })) {
      console.log('デモ用の追加データを投入しました');
    }
  }
  if (resetOnly) {
    console.log('データベースを作り直しました');
    db.close();
    return;
  }

  const handler = createHandler({
    db, levels, publicDir: path.join(ROOT, 'public'), uploadDir: UPLOAD_DIR, now: () => new Date(),
  });
  const server = http.createServer(handler);
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`起動できません：ポート ${PORT} は別のプログラムが使用中です。`);
      console.error('前に起動したサーバーを Ctrl+C で止めるか、別のポートで起動してください（例：$env:PORT=3001; node server.js）。');
    } else {
      console.error(`起動できません：${e.message}`);
    }
    db.close();
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`旅の続きパスポート: http://localhost:${PORT}/`);
  });
}

main();
