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
  kind TEXT NOT NULL CHECK(kind IN ('stamp','route')),
  spot_id INTEGER NULL, route_id INTEGER NULL, stage INTEGER NULL, year_month TEXT NULL,
  title TEXT NOT NULL, coupon TEXT NOT NULL, used_at TEXT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_visits_user ON visits(user_id, visit_date);
CREATE INDEX IF NOT EXISTS idx_rewards_user ON rewards(user_id);
CREATE INDEX IF NOT EXISTS idx_wishes_user ON wishes(user_id);
`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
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
function seedIfEmpty(db, seed) {
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM spots').get();
  if (c > 0) return false;
  tx(db, () => {
    const now = nowIso();
    const insB = db.prepare('INSERT INTO businesses(id, name, description) VALUES (?, ?, ?)');
    for (const b of seed.businesses) insB.run(b.id, b.name, b.description);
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
    if (seed.demoUser) {
      const u = seed.demoUser;
      db.prepare('INSERT INTO users(email, password_hash, nickname, created_at) VALUES (?, ?, ?, ?)')
        .run(u.email.toLowerCase(), hashPassword(u.password), u.nickname, now);
    }
  });
  return true;
}

module.exports = { openDb, tx, seedIfEmpty, nowIso };
