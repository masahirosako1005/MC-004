// 利用者側のブラッシュアップ（要件 F-17）の画面と部品
import { sound } from './sound.js';
import { h, api, toast, openModal, closeModal, store, STAMP_ICONS, fmtDate, emptyNote } from './util.js';

const SEASON_ORDER = ['春', '夏', '秋', '冬'];
const SEASON_ICON = { 春: '🌸', 夏: '🌻', 秋: '🍁', 冬: '❄️' };
const ROUTE_COLORS = ['#d9822b', '#2f6f5e', '#5b6fd6', '#b8485c', '#7a6a2f'];

/** スポットごとの色（スタンプの色分け） */
export const spotHue = (id) => (id * 47) % 360;

// ---------------- あなたの次の一歩 ----------------
export function nextStepsCard(steps) {
  if (!steps.length) return null;
  return h('section', { class: 'card next-steps' },
    h('div', { class: 'sec-head' }, h('div', {}, h('span', { class: 'kicker', 'aria-hidden': 'true' }, 'NEXT STEP'), h('h2', {}, 'あなたの次の一歩'))),
    h('ul', {}, steps.map((s) => h('li', {},
      h('a', { href: s.link, class: 'step' },
        h('span', { class: 'step-icon', 'aria-hidden': 'true' }, s.icon),
        h('span', {}, h('strong', {}, s.title), h('span', { class: 'small muted step-body' }, s.body)),
        h('span', { class: 'step-go', 'aria-hidden': 'true' }, '›'))))));
}

// ---------------- イラストマップ（外部の地図サービスは使わない） ----------------
const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of kids.flat()) if (c) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function routeMap(data, selectedRouteId) {
  const byId = new Map(data.spots.map((s) => [s.id, s]));
  const root = svg('svg', { viewBox: '0 0 100 100', class: 'map', role: 'img', 'aria-label': 'N西市の寄り道マップ（イラスト）' });
  // 海と陸（架空のイラスト）
  root.append(
    svg('rect', { x: 0, y: 0, width: 100, height: 100, class: 'map-sea' }),
    svg('path', { class: 'map-land', d: 'M0,0 L72,0 C70,10 82,12 86,8 L92,0 L100,0 L100,30 C92,34 88,44 84,48 C80,58 86,64 80,74 C74,82 62,84 56,92 L50,100 L0,100 Z' }),
    svg('path', { class: 'map-land', d: 'M82,80 C86,76 94,78 95,84 C96,90 90,94 85,92 C80,90 79,84 82,80 Z' }),
    svg('ellipse', { class: 'map-lake', cx: 18, cy: 80, rx: 9, ry: 5 }),
    svg('path', { class: 'map-hill', d: 'M10,30 L18,18 L26,30 Z M20,32 L28,20 L36,32 Z' }),
  );
  // ルート（選択中を強調）
  data.routes.forEach((r, i) => {
    const pts = r.spotIds.map((id) => byId.get(id)).filter(Boolean);
    if (pts.length < 2) return;
    const d = pts.map((p, k) => `${k ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
    const sel = r.id === selectedRouteId;
    root.append(svg('path', {
      d, class: `map-route ${sel ? 'sel' : ''}`, stroke: ROUTE_COLORS[i % ROUTE_COLORS.length],
      'stroke-width': sel ? 1.6 : 1, 'stroke-dasharray': sel ? '' : '2.2 1.4', fill: 'none',
    }));
  });
  const selRoute = data.routes.find((r) => r.id === selectedRouteId);
  // スポット
  for (const s of data.spots) {
    const inRoute = selRoute && selRoute.spotIds.includes(s.id);
    const doneThisMonth = selRoute && selRoute.visitedThisMonth.includes(s.id);
    const g = svg('a', { href: `#/spot/${s.id}`, class: `map-spot ${inRoute ? 'in-route' : ''}` },
      svg('title', {}, `${s.name}${s.visits ? `（足あと ${s.visits} 回）` : '（これから）'}`),
      svg('circle', { cx: s.x, cy: s.y, r: s.fourSeasons ? 5 : 4.2, class: `map-dot ${s.visits ? 'visited' : ''} ${s.fourSeasons ? 'four' : ''}` }),
      svg('text', { x: s.x, y: s.y + 1.6, 'text-anchor': 'middle', class: 'map-stamp' }, s.visits ? STAMP_ICONS[s.stage] : '・'),
      svg('text', { x: s.x, y: s.y + 8.5, 'text-anchor': 'middle', class: 'map-label' }, s.name.replace(/（.*）/, '')),
      doneThisMonth ? svg('text', { x: s.x + 4, y: s.y - 3, class: 'map-check' }, '✓') : null);
    root.append(g);
  }
  const legend = h('div', { class: 'map-legend' }, data.routes.map((r, i) => {
    const sw = h('i', { class: 'sw' });
    sw.style.background = ROUTE_COLORS[i % ROUTE_COLORS.length];
    return h('span', { class: r.id === selectedRouteId ? 'sel' : '' }, sw, r.name);
  }));
  return h('div', { class: 'map-wrap' }, root, legend,
    h('p', { class: 'small muted' }, 'イラストの地図です（実際の位置や距離とは異なります）。スタンプ＝あなたの足あと、✓＝今月立ち寄った場所。'));
}

// ---------------- 写真の縮小（長辺 1200px の JPEG） ----------------
export async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('写真は JPEG・PNG・WebP を選んでください');
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    const url = c.toDataURL('image/jpeg', q);
    if ((url.length - url.indexOf(',') - 1) * 0.75 <= 1024 * 1024) return url;
  }
  throw new Error('写真が大きすぎます');
}

// ---------------- 思い出とひとこと（来訪ごと） ----------------
export function openMemoryEditor(v, onSaved) {
  let rating = v.rating || 0;
  const memo = h('textarea', { maxlength: 200, rows: 3, placeholder: '例：夕焼けがきれいだった。次は春に来たい' });
  memo.value = v.memo || '';
  const photo = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  const comment = h('input', { type: 'text', maxlength: 100, placeholder: 'お店へのひとこと（任意）' });
  comment.value = v.comment || '';
  const stars = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': 'また来たい度' });
  const drawStars = () => stars.replaceChildren(...[1, 2, 3, 4, 5].map((n) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(n === rating), 'aria-label': `${n}`,
    class: `star ${n <= rating ? 'on' : ''}`, onclick: () => { rating = n; drawStars(); },
  }, '★')));
  drawStars();
  const err = h('p', { class: 'form-error', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, '保存する');
  save.addEventListener('click', async () => {
    err.textContent = '';
    save.disabled = true;
    try {
      await api('PUT', `/api/visits/${v.id}/memory`, { memo: memo.value });
      if (photo.files[0]) await api('POST', `/api/visits/${v.id}/photo`, { data: await shrinkImage(photo.files[0]) });
      if (rating) await api('PUT', `/api/visits/${v.id}/feedback`, { rating, comment: comment.value });
      toast('思い出を残しました', 'success');
      sound.play('memory');
      closeModal();
      if (onSaved) onSaved();
    } catch (e) { err.textContent = e.message; sound.play('error'); } finally { save.disabled = false; }
  });
  openModal(
    h('h2', { id: 'modal-title' }, '📷 思い出を残す'),
    h('p', { class: 'small muted' }, `${v.spotName}・${fmtDate(v.date)}`),
    h('label', { class: 'field left' }, 'ひとことメモ（200文字まで・自分だけが見られます）', memo),
    h('label', { class: 'field left' }, `写真（任意・自分だけが見られます）${v.hasPhoto ? '：登録済み（選ぶと差し替え）' : ''}`, photo),
    h('div', { class: 'field left' }, 'また来たい度', stars),
    h('label', { class: 'field left' }, 'お店へのひとこと（100文字まで・名前は伝わりません）', comment),
    err, save);
}

// ---------------- 特典をお店で見せる（全画面） ----------------
export function presentReward(w, onUse) {
  const clock = h('div', { class: 'present-clock' });
  const tick = () => { clock.textContent = new Date().toLocaleTimeString('ja-JP'); };
  tick();
  const timer = setInterval(() => { if (!document.body.contains(clock)) { clearInterval(timer); return; } tick(); }, 1000);
  const use = h('button', { type: 'button', class: 'btn btn-accent btn-block btn-big' }, 'お店の方が確認したら「使用済みにする」');
  use.addEventListener('click', async () => {
    if (!confirm('使用済みにしますか？（元に戻せません）')) return;
    try {
      await api('POST', `/api/rewards/${w.id}/use`);
      toast('使用済みにしました', 'success');
      sound.play('used');
      closeModal();
      if (onUse) onUse();
    } catch (e) { toast(e.message, 'error'); }
  });
  openModal(
    h('div', { class: 'present' },
      h('div', { class: 'present-kind' }, { route: '寄り道のごほうび', event: 'イベント特典', season: '四季コンプリート', stamp: 'スタンプのお祝い', early: '早期予約の特典', welcome: 'おかえり特典' }[w.kind] || '特典'),
      h('div', { class: 'present-coupon', id: 'modal-title' }, w.coupon),
      h('div', { class: 'present-title' }, w.title),
      h('div', { class: 'present-code' }, h('span', {}, '確認番号'), h('b', {}, w.code)),
      h('div', { class: 'small' }, `有効期限：${fmtDate(w.expiresAt)}`),
      clock,
      h('p', { class: 'small muted' }, '動いている時計で、画面のコピーではないことを確認できます。')),
    use);
  document.querySelector('.modal').classList.add('modal-present');
}

// ---------------- お知らせ一覧 ----------------
export async function renderNotices(view, refreshMe) {
  const list = await api('GET', '/api/notices/all');
  const unread = list.filter((n) => !n.read).map((n) => n.id);
  view.replaceChildren(
    h('h1', { class: 'page-title' }, 'お知らせ'),
    list.length ? h('ul', { class: 'list notice-list' }, list.map((n) => h('li', { class: n.read ? '' : 'unread' },
      h('div', { class: 'item-head' }, n.read ? null : h('span', { class: 'badge badge-status-upcoming' }, '新着'),
        n.month ? h('span', { class: 'badge' }, `${n.month}月`) : null,
        h('span', { class: 'small muted' }, `${n.businessName}・${new Date(n.createdAt).toLocaleDateString('ja-JP')}`)),
      n.title ? h('a', { href: n.spotId ? `#/spot/${n.spotId}` : '#/events' }, n.title) : null,
      h('div', {}, n.message)))) : emptyNote('お知らせはまだありません。気になるスポットをフォローすると、新しいイベントのお知らせが届きます。'));
  if (unread.length) {
    await api('POST', '/api/notices/read', { ids: unread });
    await refreshMe();
  }
}

// ---------------- 旅カレンダー ----------------
export async function renderCalendar(view, me) {
  const [wishes, story] = await Promise.all([api('GET', '/api/wishes'), api('GET', '/api/story')]);
  const [y, m0] = me.date.split('-').map(Number);
  const months = Array.from({ length: 12 }, (_, k) => { const t = (y * 12 + m0 - 1) + k; return { y: Math.floor(t / 12), m: (t % 12) + 1 }; });
  const pastByMonth = new Map();
  for (const v of story.visits) {
    const mm = Number(v.date.slice(5, 7));
    if (!pastByMonth.has(mm)) pastByMonth.set(mm, new Set());
    pastByMonth.get(mm).add(v.spotName.replace(/（.*）/, ''));
  }
  view.replaceChildren(
    h('a', { href: '#/passport', class: 'back' }, '← パスポート'),
    h('h1', { class: 'page-title' }, '旅カレンダー'),
    h('p', { class: 'small muted' }, 'これからの 12 か月に「次やりたい」を並べました。過去にその月に訪れた場所も、来年の計画のヒントに。'),
    h('ol', { class: 'trip-cal' }, months.map(({ y: yy, m }) => {
      const ws = wishes.filter((w) => !w.done && w.month === m);
      const past = pastByMonth.get(m);
      const SEASON = m >= 3 && m <= 5 ? '春' : m >= 6 && m <= 8 ? '夏' : m >= 9 && m <= 11 ? '秋' : '冬';
      return h('li', { class: `trip-month ${ws.length ? 'has' : ''}` },
        h('div', { class: 'trip-head' }, h('strong', {}, `${yy}年${m}月`), h('span', { 'aria-hidden': 'true' }, SEASON_ICON[SEASON])),
        ws.length ? h('ul', {}, ws.map((w) => h('li', {}, '☆ ', h('a', { href: `#/spot/${w.spotId}` }, w.itemTitle || w.memo), h('span', { class: 'small muted' }, ` ${w.spotName.replace(/（.*）/, '')}`))))
          : h('p', { class: 'small muted' }, h('a', { href: '#/events' }, '予定なし：イベントを探す')),
        past ? h('p', { class: 'small muted' }, `これまでの${m}月：${[...past].join('・')}`) : null);
    })));
}

// ---------------- 年間ふりかえり ----------------
export async function renderReview(view, me, year) {
  const r = await api('GET', `/api/review${year ? `?year=${year}` : ''}`);
  const yearSel = h('select', { 'aria-label': '年', class: 'select-small' }, (r.years.length ? r.years : [r.year]).map((y) => h('option', { value: y, selected: y === r.year }, `${y}年`)));
  yearSel.addEventListener('change', () => renderReview(view, me, Number(yearSel.value)));
  const stat = (label, value) => h('div', { class: 'rv-stat' }, h('div', { class: 'rv-v' }, value), h('div', { class: 'rv-l' }, label));
  view.replaceChildren(
    h('a', { href: '#/passport', class: 'back' }, '← パスポート'),
    h('section', { class: 'review-card' },
      h('div', { class: 'rv-year' }, yearSel),
      h('div', { class: 'rv-title' }, `${me.nickname}さんの N西`),
      r.visits ? h('div', {},
        h('div', { class: 'rv-grid' },
          stat('足あと', `${r.visits}回`), stat('訪れた場所', `${r.spots}/${r.totalSpots}`), stat('旅した月', `${r.activeMonths}か月`), stat('寄り道', `${r.laps}周`)),
        r.favorite ? h('p', { class: 'rv-fav' }, 'いちばん通った場所', h('strong', {}, r.favorite.name), `${r.favorite.visits}回`) : null,
        h('div', { class: 'rv-seasons' }, SEASON_ORDER.map((s) => h('span', { class: r.seasons.includes(s) ? 'on' : '' }, SEASON_ICON[s], s))),
        h('p', { class: 'small' }, `${fmtDate(r.firstVisit)} にはじまり、${fmtDate(r.lastVisit)} まで。`),
        r.titles.length ? h('div', { class: 'rv-titles' }, h('div', { class: 'small' }, `この年の称号 ${r.titles.length}`), h('ul', {}, r.titles.slice(-6).map((t) => h('li', {}, `🏅 ${t}`)))) : null,
        h('p', { class: 'rv-next' }, r.seasons.length < 4
          ? `まだ出会っていない季節：${SEASON_ORDER.filter((s) => !r.seasons.includes(s)).join('・')}。来年はその季節の N西へ。`
          : '四季すべての N西に出会いました。来年も、旅の続きを。'))
        : emptyNote('この年の足あとはまだありません')));
}

// ---------------- はじめての人向けの案内 ----------------
export function maybeOnboarding(force = false) {
  if (!force && store.get('onboarded')) return;
  store.set('onboarded', '1');
  const steps = [
    ['📷', 'スポットで QR を読み取る', '中央の「足あとを残す」を押すと、すぐにカメラが起動します。'],
    ['☆', '「次やりたい」を保存する', '気になる季節のイベントを保存すると、その月にお知らせします。'],
    ['🌱', 'スタンプが育つ', '来るたびにスタンプが成長し、特典や称号がもらえます。四季をめぐると特別な称号も。'],
  ];
  openModal(
    h('h2', { id: 'modal-title' }, 'またたびへようこそ'),
    h('ol', { class: 'onboard' }, steps.map(([i, t, d]) => h('li', {}, h('span', { class: 'onboard-icon', 'aria-hidden': 'true' }, i), h('div', {}, h('strong', {}, t), h('p', { class: 'small muted' }, d))))));
}

export { SEASON_ORDER, SEASON_ICON };
