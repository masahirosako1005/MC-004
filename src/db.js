'use strict';
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  nickname TEXT NOT NULL, demo_date TEXT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS businesses(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT);
CREATE TABLE IF NOT EXISTS spots(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, business_id INTEGER REFERENCES businesses(id),
  description TEXT, lat REAL, lng REAL, code TEXT UNIQUE NOT NULL, revisit_coupon TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seasonal_items(
  id INTEGER PRIMARY KEY, spot_id INTEGER NOT NULL REFERENCES spots(id),
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  title TEXT NOT NULL, description TEXT, is_limited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS routes(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT, route_coupon TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS route_spots(
  route_id INTEGER NOT NULL REFERENCES routes(id), spot_id INTEGER NOT NULL REFERENCES spots(id),
  PRIMARY KEY(route_id, spot_id));
CREATE TABLE IF NOT EXISTS wishes(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seasonal_item_id INTEGER NULL REFERENCES seasonal_items(id) ON DELETE SET NULL,
  spot_id INTEGER NOT NULL REFERENCES spots(id),
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  memo TEXT, done_at TEXT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS visits(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  spot_id INTEGER NOT NULL REFERENCES spots(id),
  visit_date TEXT NOT NULL, lat REAL NULL, lng REAL NULL,
  method TEXT NOT NULL CHECK(method IN ('qr','code','demo')),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, spot_id, visit_date));
CREATE TABLE IF NOT EXISTS route_completions(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_id INTEGER NOT NULL REFERENCES routes(id),
  year_month TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(user_id, route_id, year_month));
CREATE TABLE IF NOT EXISTS rewards(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('stamp','route','event','season','early','welcome')),
  spot_id INTEGER NULL, route_id INTEGER NULL, stage INTEGER NULL, year_month TEXT NULL,
  title TEXT NOT NULL, coupon TEXT NOT NULL, used_at TEXT NULL, created_at TEXT NOT NULL,
  item_id INTEGER NULL);
CREATE INDEX IF NOT EXISTS idx_visits_user ON visits(user_id, visit_date);
CREATE INDEX IF NOT EXISTS idx_rewards_user ON rewards(user_id);
CREATE INDEX IF NOT EXISTS idx_wishes_user ON wishes(user_id);
`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** 既存の DB に後から追加した列・テーブルを足す（設計書 15.1） */
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  const add = [
    ['gender', 'TEXT NULL'], ['age_group', 'TEXT NULL'], ['region', 'TEXT NULL'],
    ['is_imported', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [name, type] of add) {
    if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS legacy_rewards(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reward_name TEXT NOT NULL, prize_name TEXT NOT NULL, awarded_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_visits_spot ON visits(spot_id, visit_date);
    CREATE INDEX IF NOT EXISTS idx_visits_user_spot ON visits(user_id, spot_id, visit_date);
    CREATE INDEX IF NOT EXISTS idx_wishes_item ON wishes(seasonal_item_id, user_id);
  `);

  // 事業者：アクセスコード（S3）・おかえり特典（R10）
  const bizCols = new Set(db.prepare('PRAGMA table_info(businesses)').all().map((c) => c.name));
  if (!bizCols.has('access_code')) db.exec('ALTER TABLE businesses ADD COLUMN access_code TEXT NULL');
  if (!bizCols.has('welcome_back_coupon')) db.exec('ALTER TABLE businesses ADD COLUMN welcome_back_coupon TEXT NULL');
  // 次やりたい：来訪予定日（R1）
  const wishCols = new Set(db.prepare('PRAGMA table_info(wishes)').all().map((c) => c.name));
  if (!wishCols.has('planned_date')) db.exec('ALTER TABLE wishes ADD COLUMN planned_date TEXT NULL');

  // 季節のイベントに列を追加（設計書 17.1）
  const itemCols = new Set(db.prepare('PRAGMA table_info(seasonal_items)').all().map((c) => c.name));
  const itemAdd = [
    ['start_date', 'TEXT NULL'], ['end_date', 'TEXT NULL'], ['start_time', 'TEXT NULL'], ['end_time', 'TEXT NULL'],
    ['category', 'TEXT NULL'], ['event_coupon', 'TEXT NULL'], ['image', 'TEXT NULL'],
    ['partner_spot_id', 'INTEGER NULL'], ['partner_status', 'TEXT NULL'], ['updated_at', 'TEXT NULL'],
    ['early_coupon', 'TEXT NULL'],
  ];
  for (const [name, type] of itemAdd) {
    if (!itemCols.has(name)) db.exec(`ALTER TABLE seasonal_items ADD COLUMN ${name} ${type}`);
  }

  // rewards：kind に 'event'（17 章）・'season'（18 章）、item_id を追加（CHECK は変えられないので表を作り直す）
  const rewardsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'rewards'").get().sql;
  if (!rewardsSql.includes("'welcome'")) {
    const base = 'id, user_id, kind, spot_id, route_id, stage, year_month, title, coupon, used_at, created_at';
    rebuild(db, 'rewards', `CREATE TABLE rewards(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('stamp','route','event','season','early','welcome')),
      spot_id INTEGER NULL, route_id INTEGER NULL, stage INTEGER NULL, year_month TEXT NULL,
      title TEXT NOT NULL, coupon TEXT NOT NULL, used_at TEXT NULL, created_at TEXT NOT NULL,
      item_id INTEGER NULL)`,
    rewardsSql.includes('item_id') ? `${base}, item_id` : base);
    db.exec('CREATE INDEX IF NOT EXISTS idx_rewards_user ON rewards(user_id)');
  }

  // お知らせ：対象（target：followers を含む）と送信日時（send_at）、イベントは任意
  const NOTICES = `CREATE TABLE biz_notices(
      id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id),
      seasonal_item_id INTEGER NULL REFERENCES seasonal_items(id) ON DELETE CASCADE,
      target TEXT NOT NULL DEFAULT 'savers' CHECK(target IN ('savers','dormant','near','followers')),
      message TEXT NOT NULL, send_at TEXT NOT NULL, created_at TEXT NOT NULL)`;
  const nRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'biz_notices'").get();
  if (!nRow) db.exec(NOTICES);
  else if (!nRow.sql.includes('send_at')) {
    rebuild(db, 'biz_notices', NOTICES, 'id, business_id, seasonal_item_id, message, created_at, send_at',
      'id, business_id, seasonal_item_id, message, created_at, created_at');
  } else if (!nRow.sql.includes("'followers'")) {
    rebuild(db, 'biz_notices', NOTICES, 'id, business_id, seasonal_item_id, target, message, send_at, created_at');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS follows(
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      spot_id INTEGER NOT NULL REFERENCES spots(id), created_at TEXT NOT NULL,
      PRIMARY KEY(user_id, spot_id));
    CREATE INDEX IF NOT EXISTS idx_follows_spot ON follows(spot_id);
    CREATE TABLE IF NOT EXISTS feedback(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      spot_id INTEGER NOT NULL REFERENCES spots(id), visit_id INTEGER NOT NULL UNIQUE REFERENCES visits(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_feedback_spot ON feedback(spot_id, created_at);
    CREATE TABLE IF NOT EXISTS visit_memories(
      visit_id INTEGER PRIMARY KEY REFERENCES visits(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      memo TEXT NULL, image TEXT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_reads(
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      notice_id INTEGER NOT NULL, read_at TEXT NOT NULL,
      PRIMARY KEY(user_id, notice_id));
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS biz_notice_recipients(
      notice_id INTEGER NOT NULL REFERENCES biz_notices(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(notice_id, user_id));
    CREATE INDEX IF NOT EXISTS idx_notice_recipients_user ON biz_notice_recipients(user_id);
    CREATE INDEX IF NOT EXISTS idx_rewards_item ON rewards(item_id, user_id);
  `);
}

/**
 * 表を新しい定義で作り直してデータを移す。
 * @param cols 古い表から読む列 / @param selectCols 新しい表に入れる値（省略時は cols）
 */
function rebuild(db, table, createSql, cols, selectCols = cols) {
  const insertCols = cols;
  db.exec('PRAGMA foreign_keys = OFF');
  // 名前を変えたときに、他の表の参照先（REFERENCES）が書き換わらないようにする
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    tx(db, () => {
      db.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);
      db.exec(createSql);
      db.exec(`INSERT INTO ${table}(${insertCols}) SELECT ${selectCols} FROM ${table}_old`);
      db.exec(`DROP TABLE ${table}_old`);
    });
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/** 'YYYY-MM-DD HH:MM:SS'（日本時間）→ ISO 文字列（UTC） */
const jstToIso = (s) => new Date(`${s.replace(' ', 'T')}+09:00`).toISOString();

/**
 * サンプルデータから作った過去の活動データを投入する（取り込み済みなら何もしない）。
 * 来訪から本アプリの定義でルート制覇を計算する（特典は発行しない）。
 */
function importActivityIfMissing(db, activity) {
  if (!activity) return false;
  // サンプルデータ由来は 'sample-'、デモ用の架空データは 'demo-gen-' のメールアドレスで区別する
  const prefix = activity.emailPrefix || 'sample-';
  const { c } = db.prepare("SELECT COUNT(*) AS c FROM users WHERE is_imported = 1 AND email LIKE ? || '%'").get(prefix);
  if (c > 0) return false;
  const spotId = new Map(db.prepare('SELECT id, name FROM spots').all().map((s) => [s.name, s.id]));
  tx(db, () => {
    const insU = db.prepare(
      `INSERT OR IGNORE INTO users(id, email, password_hash, nickname, created_at, gender, age_group, region, is_imported)
       VALUES (?, ?, '!', ?, ?, ?, ?, ?, 1)`,
    );
    for (const u of activity.users) {
      insU.run(u.id, `${prefix}${u.id}@example.invalid`, String(u.name).slice(0, 20) || `traveler${u.id}`,
        u.registeredAt ? jstToIso(u.registeredAt) : nowIso(), u.gender, u.ageGroup, u.region);
    }
    const insV = db.prepare(
      `INSERT OR IGNORE INTO visits(user_id, spot_id, visit_date, lat, lng, method, created_at)
       VALUES (?, ?, ?, NULL, NULL, 'qr', ?)`,
    );
    for (const v of activity.visits) {
      const sid = spotId.get(v.spot);
      if (sid) insV.run(v.userId, sid, v.at.slice(0, 10), jstToIso(v.at));
    }
    const insL = db.prepare('INSERT INTO legacy_rewards(user_id, reward_name, prize_name, awarded_at) VALUES (?, ?, ?, ?)');
    for (const r of activity.legacyRewards) insL.run(r.userId, r.rewardName, r.prizeName, jstToIso(r.at));

    const findItem = db.prepare('SELECT id FROM seasonal_items WHERE spot_id = ? AND month = ? AND title = ?');
    const visited = db.prepare(
      "SELECT 1 AS x FROM visits WHERE user_id = ? AND spot_id = ? AND CAST(substr(visit_date, 6, 2) AS INTEGER) = ? LIMIT 1",
    );
    const insW = db.prepare('INSERT INTO wishes(user_id, seasonal_item_id, spot_id, month, memo, done_at, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)');
    for (const w of activity.wishes) {
      const item = findItem.get(w.spotId, w.month, w.title);
      if (!item) continue;
      const at = w.at ? jstToIso(w.at) : nowIso();
      insW.run(w.userId, item.id, w.spotId, w.month, visited.get(w.userId, w.spotId, w.month) ? at : null, at);
    }

    // 取り込んだ来訪から、同じ月の中で全スポットを回ったルートを制覇として記録
    db.prepare(
      `INSERT OR IGNORE INTO route_completions(user_id, route_id, year_month, created_at)
       SELECT v.user_id, rs.route_id, substr(v.visit_date, 1, 7), MAX(v.created_at)
       FROM visits v JOIN route_spots rs ON rs.spot_id = v.spot_id JOIN users u ON u.id = v.user_id AND u.is_imported = 1
       GROUP BY v.user_id, rs.route_id, substr(v.visit_date, 1, 7)
       HAVING COUNT(DISTINCT v.spot_id) = (SELECT COUNT(*) FROM route_spots r2 WHERE r2.route_id = rs.route_id)`,
    ).run();
  });
  return true;
}

/** fn をトランザクションで実行する。例外時はロールバック。 */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const nowIso = () => new Date().toISOString();

/** spots が空のときだけ初期データを入れる */
function seedIfEmpty(db, seed, { demoPassword } = {}) {
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM spots').get();
  if (c > 0) return false;
  tx(db, () => {
    const now = nowIso();
    const insB = db.prepare('INSERT INTO businesses(id, name, description) VALUES (?, ?, ?)');
    for (const b of seed.businesses) insB.run(b.id, b.name, b.description);
    const updCode = db.prepare('UPDATE businesses SET access_code = ? WHERE id = ?');
    for (const b of seed.businesses) if (b.accessCode) updCode.run(String(b.accessCode), b.id);
    const insS = db.prepare('INSERT INTO spots(id, name, business_id, description, lat, lng, code, revisit_coupon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const s of seed.spots) insS.run(s.id, s.name, s.businessId, s.description, s.lat, s.lng, s.code, s.revisitCoupon);
    const insR = db.prepare('INSERT INTO routes(id, name, description, route_coupon) VALUES (?, ?, ?, ?)');
    const insRS = db.prepare('INSERT INTO route_spots(route_id, spot_id) VALUES (?, ?)');
    for (const r of seed.routes) {
      insR.run(r.id, r.name, r.description, r.routeCoupon);
      for (const sid of r.spotIds) insRS.run(r.id, sid);
    }
    const insI = db.prepare('INSERT INTO seasonal_items(spot_id, month, title, description, is_limited, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const i of seed.seasonalItems) insI.run(i.spotId, i.month, i.title, i.description, i.isLimited ? 1 : 0, now);
    if (seed.demoUser && (demoPassword || seed.demoUser.password)) {
      const u = { ...seed.demoUser, password: demoPassword || seed.demoUser.password };
      db.prepare('INSERT INTO users(email, password_hash, nickname, created_at) VALUES (?, ?, ?, ?)')
        .run(u.email.toLowerCase(), hashPassword(u.password), u.nickname, now);
    }
  });
  return true;
}

/** 文字列から 0〜1 の値を決める（毎回同じ結果にするため） */
function hash01(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

/**
 * 取り込んだ過去の利用者について、来訪の履歴から特典（再訪ボーナス・回遊ボーナス）を再現する。
 * 一部は使用済みにする。取り込んだ利用者の特典がすでにあれば何もしない。
 */
function generateImportedRewards(db, levels, now = new Date()) {
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM rewards r JOIN users u ON u.id = r.user_id WHERE u.is_imported = 1').get();
  if (c > 0) return 0;
  const spots = new Map(db.prepare('SELECT id, name, revisit_coupon FROM spots').all().map((s) => [s.id, s]));
  const routes = new Map(db.prepare('SELECT id, name, route_coupon FROM routes').all().map((r) => [r.id, r]));
  const nowMs = now.getTime();
  const usedAt = (key, createdAt, rate) => {
    if (hash01(key) >= rate) return null;
    const t = new Date(createdAt).getTime() + (1 + Math.floor(hash01(`${key}:d`) * 20)) * 864e5;
    return t < nowMs ? new Date(t).toISOString() : null;
  };
  let n = 0;
  tx(db, () => {
    const ins = db.prepare(
      `INSERT INTO rewards(user_id, kind, spot_id, route_id, stage, year_month, title, coupon, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // 再訪ボーナス：スポットごとの来訪回数が段階の回数に達したとき
    const vs = db.prepare(
      `SELECT v.user_id, v.spot_id, v.visit_date, v.created_at FROM visits v JOIN users u ON u.id = v.user_id
       WHERE u.is_imported = 1 ORDER BY v.user_id, v.spot_id, v.visit_date`,
    ).all();
    let key = '';
    let count = 0;
    for (const v of vs) {
      const k = `${v.user_id}:${v.spot_id}`;
      count = k === key ? count + 1 : 1;
      key = k;
      const idx = levels.stampStages.findIndex((s) => s.visits === count);
      if (idx < 0) continue;
      const spot = spots.get(v.spot_id);
      const title = `${spot.name}の「${levels.stampStages[idx].name}」`;
      ins.run(v.user_id, 'stamp', v.spot_id, null, idx + 1, v.visit_date.slice(0, 7), title, spot.revisit_coupon,
        usedAt(`${k}:${idx}`, v.created_at, 0.6), v.created_at);
      n++;
    }
    // 回遊ボーナス：ルート制覇のとき
    const cs = db.prepare(
      `SELECT c.user_id, c.route_id, c.year_month, c.created_at FROM route_completions c JOIN users u ON u.id = c.user_id
       WHERE u.is_imported = 1`,
    ).all();
    for (const rc of cs) {
      const r = routes.get(rc.route_id);
      const [y, m] = rc.year_month.split('-');
      ins.run(rc.user_id, 'route', null, rc.route_id, null, rc.year_month, `${r.name}をめぐった${y}年${Number(m)}月`, r.route_coupon,
        usedAt(`${rc.user_id}:r${rc.route_id}:${rc.year_month}`, rc.created_at, 0.5), rc.created_at);
      n++;
    }
  });
  return n;
}

module.exports = { openDb, tx, seedIfEmpty, importActivityIfMissing, generateImportedRewards, nowIso };
