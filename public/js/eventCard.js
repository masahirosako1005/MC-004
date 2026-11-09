// 季節のイベントのカード（利用者の「イベント」画面と、事業者のプレビューで共通）
import { h } from './util.js';

const CATEGORY_ICONS = { 食: '🍡', 体験: '🎨', 景色: '🌄', 買い物: '🛍️', 文化: '🎻', その他: '✨' };

const md = (d) => { const [, m, day] = d.split('-').map(Number); return `${m}/${day}`; };

/** 開催日時の表示（例：11/3〜11/10 17:00〜21:00） */
export function whenText(i) {
  const parts = [];
  if (i.startDate) parts.push(i.endDate && i.endDate !== i.startDate ? `${md(i.startDate)}〜${md(i.endDate)}` : md(i.startDate));
  else parts.push(`${i.month}月中`);
  if (i.startTime) parts.push(i.endTime ? `${i.startTime}〜${i.endTime}` : `${i.startTime}〜`);
  return parts.join(' ');
}

export function statusBadge(status) {
  if (!status || status.key === 'off') return null;
  return h('span', { class: `badge badge-status-${status.key}` }, status.key === 'ongoing' ? `● ${status.label}` : status.label);
}

/**
 * @param i イベント（API の形）
 * @param opts.footer カード下部に置く要素（保存ボタンなど）
 * @param opts.showSpot スポット名のリンクを出すか
 */
export function eventCard(i, { footer = null, showSpot = true } = {}) {
  return h('article', { class: 'card item-card' },
    i.image ? h('img', { class: 'item-img', src: i.image, alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'item-head' },
      statusBadge(i.status),
      i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null,
      i.category ? h('span', { class: 'badge badge-cat' }, `${CATEGORY_ICONS[i.category] || ''} ${i.category}`) : null,
      h('span', { class: 'badge' }, `${i.month}月`)),
    h('h3', {}, i.title),
    h('div', { class: 'item-when' }, `🗓 ${whenText(i)}`),
    i.description ? h('p', {}, i.description) : null,
    i.eventCoupon ? h('div', { class: 'item-coupon' }, `🎁 期間中に来訪すると：${i.eventCoupon}`) : null,
    i.earlyCoupon ? h('div', { class: 'item-coupon item-early' }, `⭐ 「次やりたい」に保存して来訪すると：${i.earlyCoupon}`) : null,
    i.partner ? h('div', { class: 'item-partner' }, '🤝 連携：', h('a', { href: `#/spot/${i.partner.spotId}` }, i.partner.spotName)) : null,
    showSpot || footer ? h('div', { class: 'item-foot' },
      showSpot ? h('a', { href: `#/spot/${i.spotId}`, class: 'small' }, `📍 ${i.spotName || ''}`) : h('span', {}),
      footer) : null,
    i.businessName ? h('div', { class: 'small muted' }, `発信：${i.businessName}`) : null);
}

export { CATEGORY_ICONS };
