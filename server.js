// 旅の続きパスポート — サーバー起動（Node.js 標準モジュールと node:sqlite のみ使用）
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { openDb, seedIfEmpty, importActivityIfMissing } = require('./src/db');
const { loadLevels } = require('./src/logic/levels');
const { createHandler } = require('./src/router');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1'; // PC からのみ接続（設計書 1 章）
const ROOT = __dirname;
const DB_FILE = path.join(ROOT, 'data', 'app.db');
const SEED_FILE = path.join(ROOT, 'data', 'seed.json');
const ACTIVITY_FILE = path.join(ROOT, 'data', 'sample-activity.json');
const LEVELS_FILE = path.join(ROOT, 'config', 'levels.json');

function main() {
  const resetOnly = process.argv.includes('--reset-only');
  if (resetOnly) {
    try {
      for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) fs.rmSync(f, { force: true });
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
  if (fs.existsSync(ACTIVITY_FILE)) {
    const activity = JSON.parse(fs.readFileSync(ACTIVITY_FILE, 'utf8'));
    if (importActivityIfMissing(db, activity)) console.log('過去の活動データ（サンプルデータ）を取り込みました');
  }
  if (resetOnly) {
    console.log('データベースを作り直しました');
    db.close();
    return;
  }

  const handler = createHandler({ db, levels, publicDir: path.join(ROOT, 'public'), now: () => new Date() });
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
