// またたび（旅の続きパスポート） — 画面（ハッシュによる 1 ページ構成）
import { h, api, ApiError, toast, toastHooks, openModal, closeModal, store, STAMP_ICONS, season, fmtDate, emptyNote } from './util.js';
import { startScanner, stopScanner, parseQr, getLocation } from './qr.js';
import { renderBusiness } from './business.js';
import { sound, celebrationSounds } from './sound.js';
import { eventCard, CATEGORY_ICONS } from './eventCard.js';
import { icon } from './icons.js';
import {
  nextStepsCard, routeMap, openMemoryEditor, presentReward, renderNotices, renderCalendar, renderReview, maybeOnboarding,
  spotHue, SEASON_ORDER, SEASON_ICON,
} from './userViews.js';

const view = document.getElementById('view');
let me = null; // /api/me の結果

// ---------------- 段階ごとの言葉（アプリ自体が特別仕様になっていく） ----------------
const GREETINGS = [
  (n) => `ようこそ、${n}さん。N西市での旅の続きを始めましょう`,
  (n) => `おかえりなさい、${n}さん`,
  (n) => `また会えましたね、${n}さん。N西はあなたを覚えています`,
  (n) => `いつもの${n}さん、今日はどこへ行きましょう？`,
  (n) => `N西の名誉町民 ${n}さま、お待ちしておりました`,
  (n) => `N西の殿堂 ${n}さま。この街はあなたの特別な場所です`,
];

function applyRank() {
  document.body.dataset.rank = String(me.rank);
  const label = document.getElementById('rank-label');
  label.textContent = me.rank > 0 ? `${me.rankName}のパスポート` : 'はじめての旅';
  const chip = document.getElementById('date-chip');
  chip.hidden = !me.demoMode; // デモ機能がオフなら日付の切り替えを出さない（S2）
  const [, m, d] = me.date.split('-').map(Number);
  chip.textContent = `${me.isDemoDate ? 'デモ ' : ''}${m}/${d}`;
  chip.classList.toggle('is-demo', me.isDemoDate);
  // お知らせのベル：未読の数
  const badge = document.getElementById('bell-count');
  badge.textContent = me.unreadNotices > 9 ? '9+' : String(me.unreadNotices || '');
  badge.hidden = !me.unreadNotices;
  document.getElementById('bell').setAttribute('aria-label', me.unreadNotices ? `お知らせ（未読 ${me.unreadNotices} 件）` : 'お知らせ');
}

async function refreshMe() {
  me = await api('GET', '/api/me');
  applyRank();
  return me;
}

const currentMonth = () => Number(me.date.slice(5, 7));

// ---------------- 画面の切り替え ----------------
const VIEWS = {
  home: renderHome,
  spots: renderSpots,
  events: renderEvents,
  spot: renderSpot,
  checkin: renderCheckin,
  rewards: renderRewards,
  passport: renderPassport,
  demo: renderDemo,
  notices: () => renderNotices(view, refreshMe),
  calendar: () => renderCalendar(view, me),
  review: (y) => renderReview(view, me, y && /^\d{4}$/.test(y) ? Number(y) : null),
};
// 以前の URL は新しい画面へ
const ALIASES = { seasonal: 'events', routes: 'home' };

// ヘッダー中央に出す画面名
const PAGE_NAMES = {
  home: 'またたび', spots: 'スポット', events: 'イベント', spot: 'スポット', checkin: '足あとを残す', rewards: '特典', passport: 'パスポート',
  demo: 'デモ用の日付', notices: 'お知らせ', calendar: '旅カレンダー', review: '年間ふりかえり', business: '事業者画面',
};

// 画面名の上に添える小さな英字（飾り。読み上げの対象にはしない）
const PAGE_KICKERS = {
  home: 'HOME', spots: 'SPOTS', events: 'EVENTS', spot: 'SPOT', checkin: 'CHECK IN', rewards: 'REWARDS', passport: 'PASSPORT',
  demo: 'DEMO', notices: 'NEWS', calendar: 'CALENDAR', review: 'REVIEW', business: 'BUSINESS',
};

/** 見出し：小さな英字＋日本語の見出し（右側にボタンなどを置ける） */
function secHead(en, ja, extra) {
  return h('div', { class: 'sec-head' },
    h('div', {}, h('span', { class: 'kicker', 'aria-hidden': 'true' }, en), h('h2', {}, ja)),
    extra || null);
}

function setChrome(loggedIn, tab, name) {
  document.getElementById('page-name').textContent = PAGE_NAMES[name || tab] || 'またたび';
  document.getElementById('page-kicker').textContent = PAGE_KICKERS[name || tab] || '';
  document.getElementById('header').hidden = !loggedIn;
  document.getElementById('tabbar').hidden = !loggedIn;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  document.getElementById('menu').hidden = true;
}

async function route() {
  stopScanner();
  const [name = 'home', arg] = location.hash.replace(/^#\/?/, '').split('/');
  if (name === 'business') {
    // 事業者画面は認証なしのデモ機能
    setChrome(!!me, '', 'business');
    return show(() => renderBusiness(view));
  }
  if (!me) {
    try {
      await refreshMe();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setChrome(false, ''); return show(renderLogin); }
      setChrome(false, '');
      return view.replaceChildren(h('div', { class: 'card error' }, e.message));
    }
  }
  if (ALIASES[name]) { location.hash = `#/${ALIASES[name]}`; return; }
  const fn = VIEWS[name];
  if (!fn) { location.hash = '#/home'; return; }
  setChrome(true, { spot: 'events', spots: 'events', calendar: 'passport', review: 'passport', notices: 'home' }[name] || name, name);
  return show(() => fn(arg));
}

async function show(render) {
  view.replaceChildren(h('div', { class: 'loading' }, 'ページをめくっています…'));
  try {
    await render();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { me = null; setChrome(false, ''); renderLogin(); return; }
    view.replaceChildren(h('div', { class: 'card error' }, e.message || 'うまく開けませんでした。少し待ってもう一度お試しください'));
  }
  window.scrollTo(0, 0);
}

// ---------------- ログイン・新規登録 ----------------
function renderLogin() {
  let mode = 'login';
  const err = h('p', { class: 'form-error', role: 'alert' });
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', required: true, maxlength: 254 });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, minlength: 8, maxlength: 72 });
  const nick = h('input', { type: 'text', name: 'nickname', maxlength: 20, autocomplete: 'nickname' });
  const nickRow = h('label', { class: 'field', hidden: true }, 'ニックネーム（20文字まで）', nick);
  const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'ログイン');
  const switcher = h('button', { class: 'btn btn-link', type: 'button' }, 'はじめての方は新規登録');

  switcher.addEventListener('click', () => {
    mode = mode === 'login' ? 'register' : 'login';
    nickRow.hidden = mode === 'login';
    nick.required = mode === 'register';
    pass.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    submit.textContent = mode === 'login' ? 'ログイン' : '登録してはじめる';
    switcher.textContent = mode === 'login' ? 'はじめての方は新規登録' : '登録済みの方はログイン';
    err.textContent = '';
  });

  const form = h('form', { class: 'card form', novalidate: true },
    h('label', { class: 'field' }, 'メールアドレス', email),
    h('label', { class: 'field' }, 'パスワード（8文字以上）', pass),
    nickRow, err, submit, switcher);

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    if (!email.value.trim() || !pass.value) { err.textContent = 'メールアドレスとパスワードを入力してください'; return; }
    if (mode === 'register' && !nick.value.trim()) { err.textContent = 'ニックネームを入力してください'; return; }
    submit.disabled = true;
    try {
      if (mode === 'login') await api('POST', '/api/auth/login', { email: email.value, password: pass.value });
      else await api('POST', '/api/auth/register', { email: email.value, password: pass.value, nickname: nick.value });
      me = null;
      if (location.hash === '#/home') await route();
      else location.hash = '#/home';
    } catch (e) {
      err.textContent = e.message;
      sound.play('error');
    } finally {
      submit.disabled = false;
    }
  });

  view.replaceChildren(
    h('section', { class: 'login-hero' },
      h('div', { class: 'login-mark', 'aria-hidden': 'true' }, '✦'),
      h('h1', {}, 'またたび'),
      h('p', { class: 'login-tagline' }, 'N西市の旅の続きパスポート'),
      h('p', {}, '「また来よう。」には', h('ruby', {}, '理由', h('rt', {}, 'わけ')), 'がある。'),
      h('p', { class: 'muted' }, 'N西市を訪れるたびに、スタンプとあなたのパスポートが育っていきます。')),
    form,
    h('p', { class: 'muted center small' }, 'デモ版：メールアドレスは架空のものを使ってください。'),
    h('p', { class: 'center small' }, h('a', { href: '#/business' }, '事業者の方はこちら（デモ）')),
  );
}

// ---------------- ホーム ----------------
async function renderHome() {
  await refreshMe();
  const month = currentMonth();
  const s = season(month);
  const [wishes, seasonal, routes, notices, steps, mapData, anniv] = await Promise.all([
    api('GET', '/api/wishes'), api('GET', '/api/seasonal'), api('GET', '/api/routes'), api('GET', '/api/notices'),
    api('GET', '/api/next-steps'), api('GET', '/api/map'), api('GET', '/api/anniversary'),
  ]);
  const due = wishes.filter((w) => !w.done && w.month === month);

  // おかえりカード：あいさつ・アプリ段階・次の段階までの進み具合・今日の日付
  const rankFill = h('div', { class: 'welcome-fill' });
  const rankPct = me.nextRank ? Math.min(100, Math.round((me.completions / Math.max(1, me.nextRank.completions)) * 100)) : 100;
  rankFill.style.width = `${rankPct}%`;
  const welcome = h('section', { class: 'welcome' },
    h('div', { class: 'welcome-top' },
      h('div', {},
        h('p', { class: 'welcome-hello' }, GREETINGS[me.rank](me.nickname)),
        h('div', { class: 'welcome-rankname' }, me.rank > 0 ? `${me.rankName}のパスポート` : 'はじめての旅')),
      h('div', { class: 'welcome-rank', 'aria-label': `パスポートの育ち具合 ${me.rank}（5 段階中）` },
        h('span', { class: 'kicker', 'aria-hidden': 'true' }, 'RANK'),
        h('span', { class: 'welcome-num', 'aria-hidden': 'true' }, String(me.rank), h('small', {}, ' / 5')))),
    h('div', { class: 'welcome-bar', role: 'progressbar', 'aria-label': '次の段階までの進み具合', 'aria-valuenow': rankPct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, rankFill),
    h('div', { class: 'small muted' }, me.nextRank
      ? `寄り道 ${me.completions} 周・あと ${me.nextRank.completions - me.completions} 周で「${me.nextRank.name}」の装いに`
      : `寄り道 ${me.completions} 周・いちばん特別な装いになりました`),
    h('div', { class: 'welcome-date' }, icon('calendar'),
      h('span', {}, `${fmtDateW(me.date)}・${s.name}のN西${me.isDemoDate ? '（デモ用の日付）' : ''}`)));

  const banner = h('section', { class: `season-banner season-${s.key}` },
    h('div', { class: 'season-icon', 'aria-hidden': 'true' }, s.icon),
    h('div', {},
      h('div', { class: 'season-month' }, `${month}月の N西`),
      h('div', { class: 'season-text' }, due.length
        ? `保存していた「次の楽しみ」が ${due.length} 件、今かなえられます！`
        : `${s.name}の季節のイベントが ${seasonal.items.length} 件あります`)));

  const dueList = due.length
    ? h('section', { class: 'card highlight' },
      secHead('THIS MONTH', '今月かなえられる次の楽しみ'),
      h('ul', { class: 'list' }, due.map((w) => h('li', {},
        h('a', { href: `#/spot/${w.spotId}` }, w.itemTitle || w.memo),
        h('div', { class: 'small muted' }, w.spotName, w.itemTitle && w.memo ? ` ― ${w.memo}` : '')))))
    : null;

  const picks = h('section', { class: 'card' },
    secHead('SEASONAL EVENTS', `${month}月の季節のイベント`, h('a', { class: 'sec-link', href: '#/events' }, 'すべて見る')),
    seasonal.items.length
      ? h('ul', { class: 'ev-rows' }, seasonal.items.slice(0, 3).map((i) => h('li', {},
        h('a', { class: 'ev-row', href: `#/spot/${i.spotId}` },
          h('span', { class: `ev-tile ${i.isLimited ? 'limited' : ''}`, 'aria-hidden': 'true' }, h('b', {}, String(month)), h('small', {}, '月')),
          h('span', { class: 'ev-body' },
            i.isLimited ? h('span', { class: 'ev-limited' }, '季節限定') : null,
            h('strong', {}, i.title),
            h('span', { class: 'small muted' }, i.spotName)),
          icon('chevron')))))
      : emptyNote('今月の季節のイベントはまだ登録されていません'));

  // お店からのお知らせ（未読を中心に 3 件。一覧はベルから）
  const unread = notices.filter((n) => !n.read);
  const shown = (unread.length ? unread : notices).slice(0, 3);
  const shopNotices = shown.length
    ? h('section', { class: `card ${unread.length ? 'highlight' : ''}` },
      secHead('NEWS', 'お店からのお知らせ', unread.length ? h('span', { class: 'badge badge-status-upcoming' }, `新着 ${unread.length}`) : null),
      shown.map((n) => h('div', { class: 'shop-notice' },
        h('div', { class: 'item-head' }, n.month ? h('span', { class: 'badge' }, `${n.month}月`) : null,
          n.title ? h('a', { href: n.spotId ? `#/spot/${n.spotId}` : '#/events' }, n.title) : null),
        h('div', {}, n.message),
        h('div', { class: 'small muted' }, `${n.businessName}・${new Date(n.createdAt).toLocaleDateString('ja-JP')}`))),
      h('a', { class: 'btn btn-ghost btn-block', href: '#/notices' }, 'お知らせをすべて見る'))
    : null;

  view.replaceChildren(...[
    heroCarousel(month, seasonal.items.length, `${me.date.slice(0, 4)} ${s.key.toUpperCase()}`),
    welcome,
    h('div', { class: 'quick-icons' },
      h('button', { type: 'button', onclick: showAbout }, icon('info'), '概要'),
      h('button', { type: 'button', onclick: () => maybeOnboarding(true) }, icon('help'), '遊び方'),
      h('a', { href: '#/calendar' }, icon('calendar'), 'カレンダー')),
    h('a', { class: 'btn btn-primary btn-block btn-big', href: '#/checkin' }, 'ここに来た！を残す'),
    nextStepsCard(steps),
    anniversaryCard(anniv),
    shopNotices, banner,
    routeSection(routes, mapData),
    dueList,
    picks].filter(Boolean));

  // ポップアップ：同じ日・同じ内容では 1 回だけ
  if (due.length) {
    const key = `popup:${me.date}:${due.map((w) => w.id).join(',')}`;
    if (!store.get(key)) {
      store.set(key, '1');
      openModal(
        h('div', { class: `popup-season season-${s.key}` }, s.icon),
        h('h2', { id: 'modal-title' }, `${month}月になりました`),
        h('p', {}, '前に保存した「次はこれをしたい」が、いまかなえられます。'),
        h('ul', { class: 'list' }, due.map((w) => h('li', {}, h('strong', {}, w.itemTitle || w.memo), h('div', { class: 'small muted' }, w.spotName)))));
      return;
    }
  }
  maybeOnboarding();
}

// ---------------- ホーム：1 年前の今日（R8） ----------------
function anniversaryCard(list) {
  if (!list || !list.length) return null;
  return h('section', { class: 'card anniv' },
    secHead('MEMORIES', 'あのころの N西'),
    list.map((v) => h('div', { class: 'anniv-item' },
      v.hasPhoto ? h('img', { class: 'anniv-photo', src: `/api/visits/${v.visitId}/photo`, alt: '', loading: 'lazy' }) : null,
      h('div', {},
        h('div', { class: 'small muted' }, `${v.yearsAgo} 年前の ${fmtDate(v.date)}`),
        h('a', { href: `#/spot/${v.spotId}`, class: 'anniv-spot' }, v.spotName),
        v.memo ? h('p', { class: 'anniv-memo' }, v.memo) : h('p', { class: 'small muted' }, 'この日、ここにいました。'),
        h('div', { class: 'small' }, '同じ季節に、また訪れてみませんか。')))));
}

// ---------------- ホーム：キービジュアル（スライド） ----------------
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
function fmtDateW(d) {
  const [y, m, dd] = d.split('-').map(Number);
  return `${y}年${m}月${dd}日（${WEEK[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]}）`;
}

let heroTimer = 0;
function heroCarousel(month, eventCount, seasonLabel) {
  const slides = [
    { img: '/img/hero-sea.svg', light: true, brand: true, href: '#/spots', kicker: seasonLabel, title: 'めぐるほど、\nN西市が好きになる。', sub: '旅する、つながる、また、ここで。' },
    { img: '/img/hero-2.png', href: '#/events', kicker: `${month}月の季節のイベント`, title: `いまだけの楽しみが\n${eventCount}件あります`, sub: 'イベントを見る ›' },
    { img: '/img/hero-3.png', href: '#/spots/map', kicker: '寄り道ルート', title: '灯りをたどって、\n町をめぐる夜へ。', sub: 'マップを見る ›' },
    { img: '/img/hero-4.png', href: '#/passport', kicker: '四季コンプリート', title: '同じ場所の、\n四つの季節に出会う。', sub: 'スタンプ帳を見る ›' },
  ];
  const track = h('div', { class: 'hero-track', 'aria-roledescription': 'スライド', 'aria-label': 'おすすめ' },
    slides.map((x, i) => h('a', { class: `hero-slide ${x.light ? 'light' : ''}`, href: x.href, 'aria-label': `${i + 1}/${slides.length}：${x.title.replace('\n', '')}` },
      h('img', { src: x.img, alt: '', loading: i ? 'lazy' : 'eager' }),
      x.brand ? h('div', { class: 'hero-brand', 'aria-hidden': 'true' }, 'またたび', h('small', {}, 'MATATABI')) : null,
      h('div', { class: 'hero-copy' }, h('div', { class: 'hero-kicker' }, x.kicker),
        h('div', { class: 'hero-title' }, x.title.split('\n').flatMap((t, k) => (k ? [h('br'), t] : [t])))),
      h('div', { class: 'hero-sub' }, x.sub))));
  const dots = h('div', { class: 'hero-dots', role: 'tablist', 'aria-label': 'スライドの切り替え' });
  let cur = 0;
  const go = (i) => { cur = (i + slides.length) % slides.length; track.scrollTo({ left: track.clientWidth * cur, behavior: 'smooth' }); };
  const drawDots = () => dots.replaceChildren(...slides.map((_, i) => h('button', {
    type: 'button', role: 'tab', class: i === cur ? 'on' : '', 'aria-selected': String(i === cur), 'aria-label': `${i + 1}枚目`,
    onclick: () => { go(i); restart(); },
  })));
  track.addEventListener('scroll', () => {
    const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    if (i !== cur) { cur = i; drawDots(); }
  }, { passive: true });
  // 5 秒ごとに次のスライドへ（操作したら数え直す。動きを減らす設定のときは自動で送らない）
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function restart() {
    clearInterval(heroTimer);
    if (reduce) return;
    heroTimer = setInterval(() => { if (!document.body.contains(track)) { clearInterval(heroTimer); return; } go(cur + 1); }, 5000);
  }
  drawDots();
  restart();
  return h('section', { class: 'hero' }, track, dots);
}

function showAbout() {
  openModal(
    h('h2', { id: 'modal-title' }, 'またたびとは'),
    h('p', { class: 'left' }, 'またたびは、“また来たい” を約束として残し、地域と一緒に再訪の理由を育てる旅のパスポートです。N西市のスポットで QR コードを読み取ると、スタンプが育ち、特典や称号がもらえます。'),
    h('ul', { class: 'list left' },
      h('li', {}, '🌱 来るたびにスタンプが成長（芽 → 若葉 → つぼみ → 花 → 実り）'),
      h('li', {}, '🧭 同じ月にルートのスポットをすべて回ると「ひとめぐり」'),
      h('li', {}, '🍁 同じ場所の四季すべてに来ると「四季コンプリート」'),
      h('li', {}, '✦ 寄り道を重ねるほど、パスポートがあなた色に育ちます')));
}

// ---------------- スポット（マップ／リスト／イベント） ----------------
/** スポット画面の上部タブ */
function spotTabs(active) {
  return h('nav', { class: 'utabs', 'aria-label': 'スポットの表示' },
    [['map', 'マップ', '#/spots/map'], ['list', 'リスト', '#/spots'], ['events', 'イベント', '#/events']]
      .map(([k, label, href]) => h('a', { href, class: k === active ? 'on' : '', 'aria-current': k === active ? 'page' : null }, label)));
}

async function renderSpots(sub) {
  const mode = sub === 'map' ? 'map' : 'list';
  const [spots, mapData] = await Promise.all([api('GET', '/api/spots'), api('GET', '/api/map')]);
  const stages = me.stampStages;
  let course = Number(store.get('spots:course')) || 0; // 0 = すべてのコース
  if (course && !mapData.routes.some((r) => r.id === course)) course = 0;

  const routesOf = (id) => mapData.routes.filter((r) => r.spotIds.includes(id));
  const sel = h('select', { 'aria-label': 'コースで絞り込む' },
    h('option', { value: 0 }, 'すべてのコース'),
    mapData.routes.map((r) => h('option', { value: r.id, selected: r.id === course }, r.name)));
  const pill = h('label', { class: 'course-pill' }, sel, h('span', { 'aria-hidden': 'true' }, '▼'));
  const body = h('div', {});

  function draw() {
    if (mode === 'map') {
      body.replaceChildren(routeMap(mapData, course || (mapData.routes[0] && mapData.routes[0].id)));
      return;
    }
    const route = mapData.routes.find((r) => r.id === course);
    const shown = route ? spots.filter((s) => route.spotIds.includes(s.id)) : spots;
    body.replaceChildren(h('ul', { class: 'spot-list' }, shown.map((s, i) => {
      const img = h('img', { src: `/img/spot-${s.id}.png`, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.remove());
      const no = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮'[i] || `${i + 1}.`;
      return h('li', {}, h('a', { href: `#/spot/${s.id}`, class: `spot-row ${s.visits ? 'visited' : ''}` },
        h('div', { class: 'spot-thumb' }, img, s.stage ? h('span', { class: 'stamp-badge', title: stages[s.stage - 1].name }, STAMP_ICONS[s.stage]) : null),
        h('div', {},
          h('div', { class: 'spot-row-title' }, `${no}${s.name}`),
          h('div', { class: 'spot-row-tags' },
            routesOf(s.id).map((r) => h('span', { class: 'badge' }, r.name)),
            h('span', { class: 'badge' }, s.stage ? `${stages[s.stage - 1].name}・${s.visits}回` : 'これから'))),
        h('span', { class: 'spot-row-go', 'aria-hidden': 'true' }, '›')));
    })));
  }
  sel.addEventListener('change', () => { course = Number(sel.value); store.set('spots:course', String(course)); draw(); });
  draw();
  view.replaceChildren(spotTabs(mode), pill, body);
}

// ---------------- ホームの回遊ルート（横スクロールで選ぶ） ----------------
function routeSection(data, mapData) {
  if (!data.routes.length) return null;
  const [y, m] = data.yearMonth.split('-').map(Number);
  const saved = Number(store.get('home:route'));
  let selected = data.routes.find((r) => r.id === saved)
    || data.routes.find((r) => !r.completedThisMonth) || data.routes[0];

  const scroller = h('div', { class: 'route-scroller', role: 'tablist', 'aria-label': '寄り道ルートを選ぶ' });
  const detail = h('div', { class: 'route-detail' });
  // リスト／マップの切り替え（選んだ表示は端末に記憶）
  let mode = store.get('home:routeView') === 'map' ? 'map' : 'list';
  const toggle = h('div', { class: 'seg seg-small', role: 'tablist', 'aria-label': '表示の切り替え' });

  function draw() {
    scroller.replaceChildren(...data.routes.map((r) => {
      const card = h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(r.id === selected.id),
        class: `route-chip ${r.id === selected.id ? 'active' : ''} ${r.completedThisMonth ? 'done' : ''}`,
      },
      h('span', { class: 'route-chip-badge' }, `ひとめぐり ${r.completions} 回`),
      h('span', { class: 'route-chip-name' }, r.name),
      h('span', { class: 'route-chip-segs', 'aria-hidden': 'true' }, r.progress.spots.map((sp) => h('i', { class: sp.visited ? 'on' : '' }))),
      h('span', { class: 'route-chip-meta' }, r.completedThisMonth ? '✓ 今月ひとめぐり' : `今月 ${r.progress.visited} / ${r.progress.total} スポット`));
      card.addEventListener('click', () => {
        selected = r;
        store.set('home:route', String(r.id));
        draw();
      });
      return card;
    }));
    toggle.replaceChildren(...[['list', 'リスト'], ['map', 'マップ']].map(([k, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(k === mode), class: k === mode ? 'active' : '',
      onclick: () => { mode = k; store.set('home:routeView', k); draw(); },
    }, label)));
    const r = selected;
    const pct = r.progress.total ? Math.round((r.progress.visited / r.progress.total) * 100) : 0;
    const bar = h('div', { class: 'bar-fill' });
    bar.style.width = `${pct}%`;
    if (mode === 'map' && mapData) {
      detail.replaceChildren(routeMap(mapData, r.id),
        h('div', { class: 'small muted' }, `今月 ${r.progress.visited} / ${r.progress.total}・ひとめぐり ${r.completions} 回・🎁 ${r.coupon}`));
      return;
    }
    detail.replaceChildren(
      h('div', { class: 'item-head' },
        r.completedThisMonth ? h('span', { class: 'badge badge-done' }, '今月めぐり終えました') : null,
        h('span', { class: 'badge' }, `ひとめぐり ${r.completions} 回`)),
      h('h3', {}, r.name),
      h('p', { class: 'small' }, r.description),
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, bar),
      h('div', { class: 'small muted' }, `今月 ${r.progress.visited} / ${r.progress.total}`),
      h('ul', { class: 'route-spots' }, r.progress.spots.map((s) => h('li', { class: s.visited ? 'visited' : '' },
        h('span', { 'aria-hidden': 'true' }, s.visited ? '✓' : '・'), h('a', { href: `#/spot/${s.id}` }, s.name)))),
      h('div', { class: 'small' }, `🎁 ひとめぐりのごほうび：${r.coupon}`));
    // 選択中のカードが見えるようにスクロール
    const active = scroller.querySelector('.route-chip.active');
    // 横方向だけ動かす（ページ全体が縦にスクロールして、開いた直後にキービジュアルが隠れないように）
    if (active) requestAnimationFrame(() => { scroller.scrollLeft = Math.max(0, active.offsetLeft - scroller.offsetLeft - 16); });
  }
  draw();

  return h('section', { class: 'card route-card' },
    secHead('ROUTES', '寄り道ルート', toggle),
    h('p', { class: 'small muted' }, `同じ月の中でルートのスポットをすべて回ると「ひとめぐり」（毎月 1 回まで）。${y}年${m}月・通算 ${me.completions} 周`),
    scroller, detail);
}

// ---------------- イベント（季節のイベント） ----------------
async function renderEvents() {
  await refreshMe();
  let month = currentMonth();
  let category = '';
  let when = 'all'; // all / now（開催中）/ weekend（今週末）
  const chips = h('div', { class: 'month-chips', role: 'tablist', 'aria-label': '月を選ぶ' });
  const whens = h('div', { class: 'seg seg-small', role: 'tablist', 'aria-label': '時期で絞り込む' });
  // 今週末（実効日付から見た直近の土日）
  const addD = (d, n) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); };
  const dow = new Date(`${me.date}T00:00:00Z`).getUTCDay();
  const sat = dow === 0 ? addD(me.date, -1) : addD(me.date, 6 - dow);
  const sun = addD(sat, 1);
  const onWeekend = (i) => (i.startDate
    ? i.startDate <= sun && (i.endDate || i.startDate) >= sat
    : i.month === Number(sat.slice(5, 7)) || i.month === Number(sun.slice(5, 7)));
  const cats = h('div', { class: 'month-chips cat-chips', role: 'tablist', 'aria-label': 'カテゴリで絞り込む' });
  const list = h('div', {});

  async function load() {
    chips.replaceChildren(...Array.from({ length: 12 }, (_, i) => i + 1).map((m) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(m === month),
      class: `chip ${m === month ? 'active' : ''} ${m === currentMonth() ? 'now' : ''}`,
      onclick: () => { month = m; load(); },
    }, `${m}月`)));
    const q = `month=${month}${category ? `&category=${encodeURIComponent(category)}` : ''}`;
    const data = await api('GET', `/api/seasonal?${q}`);
    cats.replaceChildren(...['', ...data.categories].map((c) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(c === category), class: `chip chip-small ${c === category ? 'active' : ''}`,
      onclick: () => { category = c; load(); },
    }, c ? `${CATEGORY_ICONS[c] || ''} ${c}` : 'すべて')));
    whens.replaceChildren(...[['all', 'すべて'], ['now', '● 開催中'], ['weekend', `今週末（${Number(sat.slice(5, 7))}/${Number(sat.slice(8))}・${Number(sun.slice(8))}）`]].map(([k, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(k === when), class: k === when ? 'active' : '',
      onclick: () => { when = k; if (k !== 'all') month = Number((k === 'weekend' ? sat : me.date).slice(5, 7)); load(); },
    }, label)));
    const items = data.items.filter((i) => when === 'all' || (when === 'now' ? i.status && i.status.key === 'ongoing' : onWeekend(i)));
    const s = season(month);
    list.replaceChildren(
      h('div', { class: `season-strip season-${s.key}` }, `${s.icon} ${month}月の季節のイベント${month === currentMonth() ? '（今月）' : ''}${category ? `・${category}` : ''}`),
      items.length ? h('div', { class: 'cards' }, items.map(itemCard)) : emptyNote(when !== 'all' ? '条件に合うイベントはありません' : category ? 'このカテゴリのイベントはありません' : 'この月の季節のイベントはまだありません'));
  }
  view.replaceChildren(spotTabs('events'), h('h1', { class: 'page-title' }, 'イベント'), h('p', { class: 'muted small' }, '気になる季節のイベントは「次やりたい」に保存しておきましょう。その月になったらお知らせします。'), whens, chips, cats, list);
  await load();
}

function wishButton(item) {
  const btn = h('button', { type: 'button', class: `btn btn-small ${item.wished ? 'btn-done' : 'btn-accent'}`, disabled: item.wished },
    item.wished ? '✓ 保存済み' : '☆ 次やりたい');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('POST', '/api/wishes', { itemId: item.id });
      item.wished = true;
      btn.textContent = '✓ 保存済み';
      btn.className = 'btn btn-small btn-done';
      toast(`「${item.title}」を次やりたいに保存しました`, 'success');
      sound.play('save');
    } catch (e) {
      btn.disabled = false;
      toast(e.message, 'error');
    }
  });
  return btn;
}

function itemCard(i) {
  return eventCard(i, { footer: wishButton(i) });
}

// ---------------- スポット詳細 ----------------
async function renderSpot(id) {
  if (!/^\d+$/.test(id || '')) { location.hash = '#/events'; return; }
  const [s, seasonalAll] = await Promise.all([api('GET', `/api/spots/${id}`), api('GET', '/api/wishes')]);
  const wishedItemIds = new Set(seasonalAll.filter((w) => !w.done && w.itemId).map((w) => w.itemId));
  const stages = me.stampStages;
  const next = stages[s.stage];

  const memo = h('input', { type: 'text', maxlength: 200, placeholder: '例：夕暮れの景色を見る' });
  const monthSel = h('select', { 'aria-label': '月' }, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: i + 1 === currentMonth() }, `${i + 1}月`)));
  const freeForm = h('form', { class: 'inline-form' }, monthSel, memo, h('button', { class: 'btn btn-accent btn-small', type: 'submit' }, '保存'));
  freeForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!memo.value.trim()) { toast('やりたいことを入力してください', 'error'); return; }
    try {
      await api('POST', '/api/wishes', { spotId: s.id, month: Number(monthSel.value), memo: memo.value });
      memo.value = '';
      toast('次やりたいに保存しました', 'success');
      sound.play('save');
    } catch (e) { toast(e.message, 'error'); }
  });

  // フォロー（新しいイベントのお知らせが届く）
  const followBtn = h('button', { type: 'button', class: 'btn btn-small' });
  let following = s.following;
  const drawFollow = () => {
    followBtn.textContent = following ? '★ フォロー中' : '☆ フォローする';
    followBtn.className = `btn btn-small ${following ? 'btn-done' : 'btn-ghost'}`;
    followBtn.setAttribute('aria-pressed', String(following));
  };
  drawFollow();
  followBtn.addEventListener('click', async () => {
    try {
      const r = await api(following ? 'DELETE' : 'POST', `/api/spots/${s.id}/follow`);
      following = r.following;
      drawFollow();
      toast(following ? '新しいイベントが発信されたらお知らせします' : 'フォローを解除しました', 'success');
      if (following) sound.play('save');
    } catch (e) { toast(e.message, 'error'); }
  });
  const stamp = h('div', { class: `stamp stamp-${s.stage} ${s.seasons.length === 4 ? 'stamp-four' : ''}`, 'aria-hidden': 'true' }, STAMP_ICONS[s.stage]);
  stamp.style.setProperty('--hue', String(spotHue(s.id)));

  const heroImg = h('img', { src: `/img/spot-${s.id}.png`, alt: '' });
  heroImg.addEventListener('error', () => heroImg.parentElement && heroImg.parentElement.remove());
  view.replaceChildren(
    h('div', { class: 'spot-hero' }, heroImg),
    h('a', { href: '#/spots', class: 'back' }, '← スポット一覧'),
    h('section', { class: 'card spot-head' },
      stamp,
      h('h1', {}, s.name),
      h('div', { class: 'spot-actions' }, followBtn),
      h('p', {}, s.description),
      h('div', { class: 'small muted' }, `お店：${s.businessName || '―'}`),
      h('div', { class: 'stamp-status' },
        s.stage > 0 ? `スタンプ「${stages[s.stage - 1].name}」・ここへ来たのは ${s.visits} 回` : 'まだ出会っていない場所です',
        next ? h('div', { class: 'small muted' }, `あと ${next.visits - s.visits} 回で「${next.name}」に成長`) : h('div', { class: 'small' }, '最高段階まで育ちました！'),
        s.lastVisit ? h('div', { class: 'small muted' }, `前に来た日：${fmtDate(s.lastVisit)}`) : null),
      h('div', { class: 'season-dots', 'aria-label': `訪れた季節：${s.seasons.join('・') || 'なし'}` }, SEASON_ORDER.map((x) => h('span', { class: s.seasons.includes(x) ? 'on' : '' }, SEASON_ICON[x], x))),
      h('div', { class: 'small muted' }, s.seasons.length === 4 ? '四季コンプリート！この場所の四季を知っています' : `四季コンプリートまで、あと ${4 - s.seasons.length} 季節`)),
    h('section', { class: 'card' },
      h('h2', {}, 'このスポットの季節のイベント'),
      s.items.length ? h('div', { class: 'cards' }, s.items.map((i) => eventCard(i, {
        showSpot: i.spotId !== s.id, footer: wishButton({ ...i, wished: wishedItemIds.has(i.id) }),
      }))) : emptyNote('まだ登録されていません')),
    h('section', { class: 'card' },
      h('h2', {}, '自分だけの「次はこれをしたい」'),
      freeForm));
}

// ---------------- 来訪記録 ----------------
async function renderCheckin() {
  const spots = me.demoMode ? await api('GET', '/api/checkin/demo-spots') : [];
  const video = h('video', { class: 'qr-video', playsinline: true, muted: true, hidden: true });
  const camMsg = h('p', { class: 'small muted' }, 'スポットに掲示された QR コードを読み取ってください。');
  const camBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block btn-big', hidden: true }, '📷 もう一度カメラで読み取る');
  const status = h('p', { class: 'small', role: 'status' });
  const fallback = h('p', { class: 'cam-fallback', hidden: true });

  // 画面を開いたらすぐカメラを起動する（ワンタップで読み取り開始）
  async function startCam() {
    camBtn.hidden = true;
    fallback.hidden = true;
    status.textContent = 'カメラを起動しています…';
    try {
      video.hidden = false;
      await startScanner(video, (text) => {
        const code = parseQr(text);
        sound.play('scan');
        video.hidden = true;
        camBtn.hidden = false;
        status.textContent = '';
        doCheckin(code, 'qr');
      });
      if (!view.contains(video)) { stopScanner(); return; } // 起動中に別の画面へ移った
      status.textContent = 'QR コードを枠の中に映してください';
    } catch (e) {
      video.hidden = true;
      camBtn.hidden = false;
      status.textContent = '';
      fallback.textContent = `${e.message}（下の「コード入力」または「デモ用」から記録できます）`;
      fallback.hidden = false;
    }
  }
  camBtn.addEventListener('click', startCam);

  const codeInput = h('input', { type: 'text', maxlength: 40, placeholder: '例：NS-ABC234', autocapitalize: 'characters', 'aria-label': 'スポットのコード' });
  const codeForm = h('form', { class: 'inline-form' }, codeInput, h('button', { class: 'btn btn-accent', type: 'submit' }, '記録'));
  codeForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!codeInput.value.trim()) { toast('コードを入力してください', 'error'); return; }
    doCheckin(codeInput.value.trim(), 'code');
  });

  const demoSel = h('select', { 'aria-label': 'スポット' }, spots.map((s) => h('option', { value: s.code }, s.name)));
  const demoBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, 'デモ用：足あとを残す');
  demoBtn.addEventListener('click', () => doCheckin(demoSel.value, 'demo'));

  let busy = false;
  async function doCheckin(code, method) {
    if (busy) return;
    busy = true;
    stopScanner();
    status.textContent = '位置情報を確認しています…';
    try {
      const loc = await getLocation();
      status.textContent = '記録しています…';
      const r = await api('POST', '/api/checkin', { code, method, lat: loc.lat, lng: loc.lng });
      status.textContent = '';
      codeInput.value = '';
      await refreshMe();
      celebrate(r);
    } catch (e) {
      status.textContent = '';
      toast(e.message, e.status === 409 ? 'info' : 'error');
    } finally {
      busy = false;
    }
  }

  view.replaceChildren(...[
    h('h1', { class: 'page-title' }, '足あとを残す'),
    h('section', { class: 'card' }, camMsg, h('div', { class: 'qr-frame' }, video), status, fallback, camBtn),
    h('section', { class: 'card' },
      h('h2', {}, 'カメラが使えないとき'),
      h('p', { class: 'small muted' }, 'QR コードの下に書かれたコードを入力してください。'),
      codeForm),
    me.demoMode ? h('section', { class: 'card demo-box' },
      h('h2', {}, 'デモ用'),
      h('p', { class: 'small muted' }, '現地にいなくても、スポットを選んで足あとを残せます（デモ版のみ）。'),
      h('div', { class: 'inline-form' }, demoSel, demoBtn)) : null,
    h('p', { class: 'small muted center' }, `記録される日付：${fmtDate(me.date)}${me.isDemoDate ? '（デモ用の日付）' : ''}`)].filter(Boolean));
  startCam();
}

function celebrate(r) {
  sound.play(celebrationSounds(r));
  const stageName = r.stageName || '';
  const stamp = h('div', { class: `stamp stamp-big stamp-${r.stage} pop`, 'aria-hidden': 'true' }, STAMP_ICONS[r.stage]);
  stamp.style.setProperty('--hue', String(spotHue(r.spot.id)));
  const parts = [
    stamp,
    h('h2', { id: 'modal-title' }, r.visits === 1 ? 'はじめまして！' : r.stageUp ? 'おかえりなさい。スタンプが育ちました' : 'おかえりなさい'),
    h('p', {}, `${r.spot.name}`),
    h('p', { class: 'small muted' }, `ここへ来るのは ${r.visits} 回目・スタンプ「${stageName}」${r.locationKnown ? '' : '（位置不明で記録）'}`),
  ];
  if (r.seasonComplete) parts.push(h('div', { class: 'rank-up' }, '🌸🌻🍁❄️ 四季コンプリート！この場所の四季を知る人になりました'));
  for (const c of r.completedRoutes) {
    parts.push(h('div', { class: 'route-done' }, `🧭 「${c.name}」を今月ぐるりとめぐりました！`));
  }
  if (r.rewards.length) {
    parts.push(h('h3', {}, '受け取った贈りもの'));
    for (const w of r.rewards) parts.push(couponTicket(w));
  }
  if (r.rankUp) {
    parts.push(h('div', { class: 'rank-up' }, `✦ パスポートが「${r.rankName}」の装いになりました ✦`));
  }
  // 近くの次の一歩（R5）：同じルートで今月まだ訪れていないスポット
  if (r.nextNearby && r.nextNearby.length) {
    parts.push(h('div', { class: 'nearby' },
      h('h3', {}, '🧭 ここから、次の一歩'),
      h('ul', {}, r.nextNearby.map((n) => h('li', {},
        h('a', { href: `#/spot/${n.id}`, onclick: closeModal }, n.name),
        h('span', { class: 'small muted' }, ` ― 「${n.routeName}」はあと ${n.left} か所で今月ひとめぐり`))))));
  }
  // 来訪の後の導線：思い出を残す・ひとこと（UI/UX の改善）
  const memoBtn = h('button', { type: 'button', class: 'btn btn-accent btn-block' }, '📷 思い出とひとことを残す');
  memoBtn.addEventListener('click', () => openMemoryEditor({ id: r.visitId, spotName: r.spot.name, date: r.visitDate }));
  parts.push(memoBtn);
  if (r.rewards.length) parts.push(h('a', { class: 'btn btn-ghost btn-block', href: '#/rewards', onclick: closeModal }, '🎁 特典を見る'));
  openModal(...parts);
}

const KIND_LABEL = { route: '寄り道のごほうび', event: 'イベント特典', season: '四季コンプリート', stamp: 'スタンプのお祝い', early: '早期予約の特典', welcome: 'おかえり特典' };
const KIND_ICON = { route: '🧭', event: '🎐', season: '🍁', stamp: '🏅', early: '⭐', welcome: '🏠' };

function couponTicket(w, extra) {
  const daysLeft = w.expiresAt && me ? Math.round((Date.parse(w.expiresAt) - Date.parse(me.date)) / 864e5) : null;
  // チケット風：上（種類・特典・称号）と下（期限・ボタン）を点線で区切る
  return h('div', { class: `ticket ${w.used ? 'used' : ''} ${w.expired ? 'expired' : ''} kind-${w.kind}` },
    h('div', { class: 'ticket-head' },
      h('div', { class: 'ticket-kind' }, KIND_LABEL[w.kind] || '特典'),
      h('div', { class: 'ticket-coupon' }, w.coupon),
      h('div', { class: 'ticket-title' }, `称号「${w.title}」`)),
    h('div', { class: 'ticket-foot' },
      w.expiresAt && !w.used ? h('div', { class: `ticket-exp ${!w.expired && daysLeft !== null && daysLeft <= 14 ? 'soon' : ''}` },
        w.expired ? `有効期限切れ（${fmtDate(w.expiresAt)}）` : `有効期限：${fmtDate(w.expiresAt)}${daysLeft !== null && daysLeft <= 14 ? `（あと${daysLeft}日）` : ''}`) : null,
      extra || null));
}

// ---------------- 特典 ----------------
async function renderRewards() {
  const pp = await api('GET', '/api/passport');
  me = pp.me;
  applyRank();
  const usable = pp.rewards.filter((w) => !w.used && !w.expired);
  const expired = pp.rewards.filter((w) => !w.used && w.expired);
  const used = pp.rewards.filter((w) => w.used);

  const usableTicket = (w) => {
    const show = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, 'お店で見せる');
    show.addEventListener('click', () => presentReward(w, renderRewards));
    return couponTicket(w, show);
  };

  view.replaceChildren(...[
    h('h1', { class: 'page-title' }, '特典'),
    h('p', { class: 'muted small' }, 'スタンプの成長・寄り道ルートのひとめぐり・季節のイベント・四季コンプリートでもらえる、事業者からの特典です。「お店で見せる」を押して、画面をお店の方に見せてください。'),
    h('section', { class: 'tickets-sec' },
      secHead('AVAILABLE', `使える特典（${usable.length}）`),
      usable.length ? h('div', { class: 'tickets' }, usable.map(usableTicket)) : emptyNote('寄り道してスタンプを育てると、お店から贈りものが届きます')),
    expired.length ? h('details', { class: 'card' }, h('summary', {}, `有効期限切れ（${expired.length}）`), h('div', { class: 'tickets' }, expired.map((w) => couponTicket(w)))) : null,
    used.length ? h('details', { class: 'card' },
      h('summary', {}, `使用済み（${used.length}）`),
      h('div', { class: 'tickets' }, used.map((w) => couponTicket(w, h('div', { class: 'small muted' }, `使用済み・${new Date(w.usedAt).toLocaleDateString('ja-JP')}`))))) : null,
  ].filter(Boolean));
}

// ---------------- マイパスポート（タブ：スタンプ／物語／称号／次やりたい） ----------------
const PASSPORT_TABS = [['stamps', 'スタンプ'], ['story', '物語'], ['titles', '称号'], ['wishes', '次やりたい']];

async function renderPassport(tabArg) {
  const [pp, wishes, story] = await Promise.all([api('GET', '/api/passport'), api('GET', '/api/wishes'), api('GET', '/api/story')]);
  me = pp.me;
  applyRank();
  const stages = me.stampStages;
  let tab = PASSPORT_TABS.some(([k]) => k === tabArg) ? tabArg : (store.get('passport:tab') || 'stamps');
  const body = h('div', {});
  const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'パスポートの切り替え' });

  function drawTabs() {
    tabs.replaceChildren(...PASSPORT_TABS.map(([k, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(k === tab), class: k === tab ? 'active' : '',
      onclick: () => { tab = k; store.set('passport:tab', k); drawTabs(); draw(); },
    }, label)));
  }

  // スタンプ帳（スポットごとの色・四季・成長）
  function stampsView() {
    const four = pp.spots.filter((s) => s.seasons.length === 4).length;
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'スタンプ帳'), h('span', { class: 'small muted' }, `四季コンプリート ${four}/${pp.spots.length}`)),
      h('div', { class: 'stamp-grid' }, pp.spots.map((s) => {
        const st = h('div', { class: `stamp stamp-${s.stage} ${s.seasons.length === 4 ? 'stamp-four' : ''}`, 'aria-hidden': 'true' }, STAMP_ICONS[s.stage]);
        st.style.setProperty('--hue', String(spotHue(s.id)));
        return h('a', { href: `#/spot/${s.id}`, class: 'stamp-cell' },
          st,
          h('div', { class: 'stamp-name' }, s.name),
          h('div', { class: 'small muted' }, s.stage > 0 ? `${stages[s.stage - 1].name}・${s.visits}回` : 'これから'),
          h('div', { class: 'mini-seasons', 'aria-label': `訪れた季節：${s.seasons.join('・') || 'なし'}` },
            SEASON_ORDER.map((x) => h('span', { class: s.seasons.includes(x) ? 'on' : '' }, SEASON_ICON[x]))));
      })));
  }

  // あなたと N西の物語（思い出アルバム）
  function storyView() {
    if (!story.visits.length) return h('section', { class: 'card' }, emptyNote('足あとを残すと、ここに旅の物語がたまっていきます'));
    return h('section', { class: 'card' },
      h('h2', {}, 'あなたと N西の物語'),
      h('ol', { class: 'timeline' }, story.visits.map((v) => {
        const edit = h('button', { type: 'button', class: 'btn btn-small btn-ghost' }, v.memo || v.hasPhoto || v.rating ? '編集' : '📷 思い出を残す');
        edit.addEventListener('click', () => openMemoryEditor(v, () => renderPassport('story')));
        return h('li', { class: 'tl-item' },
          h('div', { class: 'tl-date' }, fmtDate(v.date)),
          h('div', { class: 'tl-body' },
            h('a', { href: `#/spot/${v.spotId}`, class: 'tl-spot' }, v.spotName),
            v.hasPhoto ? h('img', { class: 'tl-photo', src: `/api/visits/${v.id}/photo?v=${encodeURIComponent(v.memo || '')}${Date.now()}`, alt: `${v.spotName}の思い出の写真`, loading: 'lazy' }) : null,
            v.memo ? h('p', { class: 'tl-memo' }, v.memo) : null,
            v.rating ? h('div', { class: 'small' }, 'また来たい度 ', h('span', { class: 'stars-view' }, '★'.repeat(v.rating) + '☆'.repeat(5 - v.rating)), v.comment ? ` ―「${v.comment}」` : '') : null,
            h('div', { class: 'row-actions' }, edit)));
      })));
  }

  // 称号の飾り棚
  function titlesView() {
    const titles = [...pp.rewards].sort((a, b) => a.id - b.id);
    if (!titles.length) return h('section', { class: 'card' }, emptyNote('寄り道すると称号がもらえます'));
    const groups = ['season', 'route', 'event', 'stamp'].map((k) => [k, titles.filter((t) => t.kind === k)]).filter(([, l]) => l.length);
    return h('section', { class: 'card shelf' },
      h('h2', {}, `称号の飾り棚（${titles.length}）`),
      groups.map(([k, list]) => h('div', { class: 'shelf-row' },
        h('h3', {}, `${KIND_ICON[k]} ${KIND_LABEL[k]}（${list.length}）`),
        h('ul', { class: 'shelf-items' }, list.map((t) => h('li', { class: `medal medal-${k}` }, t.title))))));
  }

  function wishesView() {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, '次はこれをしたい'), h('a', { href: '#/calendar', class: 'small' }, '📅 旅カレンダー')),
      wishes.length ? h('ul', { class: 'list' }, wishes.map((w) => {
        const doneBtn = h('button', { type: 'button', class: 'btn btn-small btn-ghost' }, w.done ? '戻す' : 'かなえた');
        doneBtn.addEventListener('click', async () => {
          try { await api('PATCH', `/api/wishes/${w.id}`, { done: !w.done }); renderPassport('wishes'); } catch (e) { toast(e.message, 'error'); }
        });
        const delBtn = h('button', { type: 'button', class: 'btn btn-small btn-link' }, '削除');
        delBtn.addEventListener('click', async () => {
          if (!confirm('この「次やりたい」を削除しますか？')) return;
          try { await api('DELETE', `/api/wishes/${w.id}`); renderPassport('wishes'); } catch (e) { toast(e.message, 'error'); }
        });
        // 来訪予定日（R1）：決めるとホームにカウントダウンが出る
        const planIn = h('input', { type: 'date', value: w.plannedDate || '', 'aria-label': '行く予定の日', class: 'plan-date' });
        planIn.addEventListener('change', async () => {
          try {
            await api('PATCH', `/api/wishes/${w.id}`, { plannedDate: planIn.value || null });
            toast(planIn.value ? `${fmtDate(planIn.value)} に行く予定にしました` : '予定日を外しました', 'success');
          } catch (e) { toast(e.message, 'error'); }
        });
        return h('li', { class: w.done ? 'done' : (w.month === currentMonth() ? 'now' : '') },
          h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${w.month}月`), w.done ? h('span', { class: 'badge badge-done' }, 'かなえた') : null,
            w.plannedDate && !w.done ? h('span', { class: 'badge badge-status-upcoming' }, `📆 ${w.plannedDate.slice(5).replace('-', '/')} に行く`) : null),
          h('strong', {}, w.itemTitle || w.memo),
          h('div', { class: 'small muted' }, w.spotName, w.itemTitle && w.memo ? ` ― ${w.memo}` : ''),
          w.done ? null : h('label', { class: 'plan-row' }, '行く日を決める ', planIn),
          h('div', { class: 'row-actions' }, doneBtn, delBtn));
      })) : emptyNote('イベントから「次やりたい」を保存しましょう'));
  }

  function draw() {
    body.replaceChildren({ stamps: stampsView, story: storyView, titles: titlesView, wishes: wishesView }[tab]());
  }

  drawTabs();
  draw();
  view.replaceChildren(
    h('section', { class: 'passport-cover' },
      h('div', { class: 'cover-top' },
        h('div', {},
          h('div', { class: 'cover-kicker', 'aria-hidden': 'true' }, 'N-NISHI CITY PASSPORT'),
          h('div', { class: 'cover-title' }, 'またたび'),
          h('div', { class: 'cover-name' }, me.nickname)),
        h('div', { class: 'cover-rank' }, me.rank > 0 ? `${me.rankName}のパスポート` : 'はじめての旅')),
      h('dl', { class: 'cover-stats' },
        [['寄り道', me.completions, '周'], ['足あと', story.visits.length, '回'], ['スポット', pp.spots.filter((x) => x.stage > 0).length, 'か所'], ['称号', pp.rewards.length, 'こ']]
          .map(([label, n, unit]) => h('div', {}, h('dd', {}, String(n), h('small', {}, unit)), h('dt', {}, label)))),
      h('div', { class: 'cover-links' },
        h('a', { href: '#/review' }, '年間ふりかえり'),
        h('a', { href: '#/calendar' }, '旅カレンダー'))),
    tabs, body);
}

// ---------------- デモ用の日付 ----------------
async function renderDemo() {
  await refreshMe();
  const year = Number(me.date.slice(0, 4));
  const dateInput = h('input', { type: 'date', value: me.date, min: '2000-01-01', max: '2100-12-31', 'aria-label': '日付' });

  async function setDate(d) {
    try {
      me = await api('PUT', '/api/me/demo-date', { date: d });
      applyRank();
      toast(d ? `日付を ${fmtDate(me.date)} にしました` : '今日の日付に戻しました', 'success');
      renderDemo();
    } catch (e) { toast(e.message, 'error'); }
  }
  function addDays(n) {
    const [y, m, d] = me.date.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + n));
    return dt.toISOString().slice(0, 10);
  }

  view.replaceChildren(
    h('h1', { class: 'page-title' }, 'デモ用の日付'),
    h('section', { class: 'card' },
      h('p', {}, '現在の日付：', h('strong', {}, fmtDate(me.date)), me.isDemoDate ? '（デモ用）' : '（今日）'),
      h('p', { class: 'small muted' }, '季節のイベント・お知らせ・足あと・寄り道の月ごとの集計は、この日付で動きます。この設定はあなただけに反映されます。'),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn btn-accent', onclick: () => setDate(addDays(1)) }, '翌日へ ▶'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => setDate(null) }, '今日に戻す'))),
    h('section', { class: 'card' },
      h('h2', {}, '月を進める（その月の 1 日へ）'),
      h('p', { class: 'small muted' }, '今の月より前の月を選ぶと、翌年のその月になります。'),
      h('div', { class: 'month-chips wrap' }, Array.from({ length: 12 }, (_, i) => i + 1).map((m) => h('button', {
        type: 'button', class: `chip ${m === currentMonth() ? 'active' : ''}`,
        onclick: () => setDate(`${m < currentMonth() ? year + 1 : year}-${String(m).padStart(2, '0')}-01`),
      }, `${m}月`))),
      h('h2', {}, '日付を指定'),
      h('div', { class: 'inline-form' }, dateInput,
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => dateInput.value && setDate(dateInput.value) }, '設定'))));
}

// ---------------- 起動 ----------------
document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
document.getElementById('menu-btn').addEventListener('click', () => {
  const m = document.getElementById('menu');
  m.hidden = !m.hidden;
  document.getElementById('menu-btn').setAttribute('aria-expanded', String(!m.hidden));
});
// 効果音：メニューでオン／オフ（最初はオフ）。うまくいかなかったお知らせには控えめな音を付ける
const soundBtn = document.getElementById('sound-btn');
function drawSoundBtn() {
  soundBtn.textContent = `効果音：${sound.enabled ? 'オン' : 'オフ'}`;
  soundBtn.setAttribute('aria-pressed', String(sound.enabled));
}
soundBtn.addEventListener('click', () => {
  sound.setEnabled(!sound.enabled);
  drawSoundBtn();
  sound.play('save'); // オンにしたときの確認の音
});
drawSoundBtn();
toastHooks.error = () => sound.play('error');
// ブラウザは操作のあとでないと音を出せないので、最初の操作で準備する
document.addEventListener('pointerdown', () => sound.unlock(), { passive: true });
document.addEventListener('keydown', () => sound.unlock());
document.getElementById('logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout'); } catch { /* 無視 */ }
  me = null;
  document.body.dataset.rank = '0';
  location.hash = '#/login';
});
window.addEventListener('hashchange', route);
if (!location.hash) location.hash = '#/home';
route();
