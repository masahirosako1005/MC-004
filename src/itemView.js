'use strict';
// 季節のイベントを画面に返す形（利用者側・事業者側で共通）
const { eventStatus } = require('./logic/eventStatus');

/** SELECT で使う列（別名 i のテーブル） */
const ITEM_COLS = `i.id, i.spot_id, i.month, i.title, i.description, i.is_limited, i.start_date, i.end_date, i.start_time, i.end_time,
  i.category, i.event_coupon, i.early_coupon, i.image, i.partner_spot_id, i.partner_status`;

/** 連携先（承認済みのときだけ表示する）の名前 */
function partnerOf(db, row) {
  if (!row.partner_spot_id) return null;
  const p = db.prepare(
    'SELECT s.id, s.name, b.name AS business_name FROM spots s LEFT JOIN businesses b ON b.id = s.business_id WHERE s.id = ?',
  ).get(row.partner_spot_id);
  return p ? { spotId: p.id, spotName: p.name, businessName: p.business_name, status: row.partner_status || 'pending' } : null;
}

function itemJson(db, row, date, { forBusiness = false } = {}) {
  const partner = partnerOf(db, row);
  const out = {
    id: row.id,
    spotId: row.spot_id,
    month: row.month,
    title: row.title,
    description: row.description,
    isLimited: row.is_limited === 1,
    startDate: row.start_date,
    endDate: row.end_date,
    startTime: row.start_time,
    endTime: row.end_time,
    category: row.category,
    eventCoupon: row.event_coupon,
    earlyCoupon: row.early_coupon,
    image: row.image ? `/uploads/${row.image}` : null,
    status: eventStatus(row, date),
  };
  if (forBusiness) out.partner = partner;
  else out.partner = partner && partner.status === 'approved' ? partner : null;
  return out;
}

module.exports = { ITEM_COLS, itemJson };
