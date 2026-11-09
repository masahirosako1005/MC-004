// 旅の続きパスポート — 画面（ハッシュによる 1 ページ構成）
import { h, api, ApiError, toast, openModal, closeModal, store, STAMP_ICONS, season, fmtDate, emptyNote } from './util.js';
import { startScanner, stopScanner, parseQr, getLocation } from './qr.js';
import { renderBusiness } from './business.js';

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
  label.textContent = me.rank > 0 ? `${me.rankName}仕様` : 'はじめての旅';
  const chip = document.getElementById('date-chip');
  const [, m, d] = me.date.split('-').map(Number);
  chip.textContent = `${me.isDemoDate ? 'デモ ' : ''}${m}/${d}`;
  chip.classList.toggle('is-demo', me.isDemoDate);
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
  events: renderEvents,
  spot: renderSpot,
  checkin: renderCheckin,
  rewards: renderRewards,
  passport: renderPassport,
  demo: renderDemo,
};
// 以前の URL は新しい画面へ
const ALIASES = { seasonal: 'events', routes: 'home' };

function setChrome(loggedIn, tab) {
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
    setChrome(!!me, '');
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
  setChrome(true, name === 'spot' ? 'events' : name);
  return show(() => fn(arg));
}

async function show(render) {
  view.replaceChildren(h('div', { class: 'loading' }, '読み込み中…'));
  try {
    await render();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { me = null; setChrome(false, ''); renderLogin(); return; }
    view.replaceChildren(h('div', { class: 'card error' }, e.message || 'エラーが発生しました'));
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
    } finally {
      submit.disabled = false;
    }
  });

  view.replaceChildren(
    h('section', { class: 'login-hero' },
      h('div', { class: 'login-mark', 'aria-hidden': 'true' }, '✦'),
      h('h1', {}, '旅の続きパスポート'),
      h('p', {}, '一度訪れた場所に、また来たい理由を。'),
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
  const [wishes, seasonal, routes, notices] = await Promise.all([
    api('GET', '/api/wishes'), api('GET', '/api/seasonal'), api('GET', '/api/routes'), api('GET', '/api/notices'),
  ]);
  const due = wishes.filter((w) => !w.done && w.month === month);

  const rankBox = h('section', { class: 'card rank-card' },
    h('div', { class: 'rank-title' }, me.rank > 0 ? `${me.rankName}` : 'はじめての旅'),
    h('div', { class: 'rank-meta' }, `回遊 ${me.completions} 周`),
    me.nextRank
      ? h('div', { class: 'small muted' }, `あと ${me.nextRank.completions - me.completions} 周で「${me.nextRank.name}」仕様に`)
      : h('div', { class: 'small' }, '最高の特別仕様です'));

  const banner = h('section', { class: `season-banner season-${s.key}` },
    h('div', { class: 'season-icon', 'aria-hidden': 'true' }, s.icon),
    h('div', {},
      h('div', { class: 'season-month' }, `${month}月の N西`),
      h('div', { class: 'season-text' }, due.length
        ? `保存していた「次の楽しみ」が ${due.length} 件、今かなえられます！`
        : `${s.name}の季節のイベントが ${seasonal.items.length} 件あります`)));

  const dueList = due.length
    ? h('section', { class: 'card highlight' },
      h('h2', {}, '今月かなえられる次の楽しみ'),
      h('ul', { class: 'list' }, due.map((w) => h('li', {},
        h('a', { href: `#/spot/${w.spotId}` }, w.itemTitle || w.memo),
        h('div', { class: 'small muted' }, w.spotName, w.itemTitle && w.memo ? ` ― ${w.memo}` : '')))))
    : null;

  const picks = h('section', { class: 'card' },
    h('h2', {}, `${month}月の季節のイベント`),
    seasonal.items.length
      ? h('ul', { class: 'list' }, seasonal.items.slice(0, 3).map((i) => h('li', {},
        i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null,
        h('a', { href: `#/spot/${i.spotId}` }, i.title),
        h('div', { class: 'small muted' }, i.spotName))))
      : emptyNote('今月の季節のイベントはまだ登録されていません'),
    h('a', { class: 'btn btn-ghost btn-block', href: '#/events' }, 'すべて見る'));

  // お店からのお知らせ（自分が保存中のイベントへ）
  const shopNotices = notices.length
    ? h('section', { class: 'card highlight' },
      h('h2', {}, '📣 お店からのお知らせ'),
      notices.map((n) => h('div', { class: 'shop-notice' },
        h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${n.month}月`), h('a', { href: `#/spot/${n.spotId}` }, n.title)),
        h('div', {}, n.message),
        h('div', { class: 'small muted' }, `${n.businessName}・${new Date(n.createdAt).toLocaleDateString('ja-JP')}`))))
    : null;

  view.replaceChildren(...[
    h('p', { class: 'greeting' }, GREETINGS[me.rank](me.nickname)),
    banner, shopNotices, rankBox, dueList,
    routeSection(routes),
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
    }
  }
}

// ---------------- ホームの回遊ルート（横スクロールで選ぶ） ----------------
function routeSection(data) {
  if (!data.routes.length) return null;
  const [y, m] = data.yearMonth.split('-').map(Number);
  const saved = Number(store.get('home:route'));
  let selected = data.routes.find((r) => r.id === saved)
    || data.routes.find((r) => !r.completedThisMonth) || data.routes[0];

  const scroller = h('div', { class: 'route-scroller', role: 'tablist', 'aria-label': '回遊ルートを選ぶ' });
  const detail = h('div', { class: 'route-detail' });

  function draw() {
    scroller.replaceChildren(...data.routes.map((r) => {
      const card = h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(r.id === selected.id),
        class: `route-chip ${r.id === selected.id ? 'active' : ''} ${r.completedThisMonth ? 'done' : ''}`,
      },
      h('span', { class: 'route-chip-name' }, r.name),
      h('span', { class: 'route-chip-meta' }, r.completedThisMonth ? '✓ 今月制覇' : `今月 ${r.progress.visited}/${r.progress.total}`));
      card.addEventListener('click', () => {
        selected = r;
        store.set('home:route', String(r.id));
        draw();
      });
      return card;
    }));
    const r = selected;
    const pct = r.progress.total ? Math.round((r.progress.visited / r.progress.total) * 100) : 0;
    const bar = h('div', { class: 'bar-fill' });
    bar.style.width = `${pct}%`;
    detail.replaceChildren(
      h('div', { class: 'item-head' },
        r.completedThisMonth ? h('span', { class: 'badge badge-done' }, '今月制覇済み') : null,
        h('span', { class: 'badge' }, `制覇 ${r.completions} 回`)),
      h('h3', {}, r.name),
      h('p', { class: 'small' }, r.description),
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, bar),
      h('div', { class: 'small muted' }, `今月 ${r.progress.visited} / ${r.progress.total}`),
      h('ul', { class: 'route-spots' }, r.progress.spots.map((s) => h('li', { class: s.visited ? 'visited' : '' },
        h('span', { 'aria-hidden': 'true' }, s.visited ? '✓' : '・'), h('a', { href: `#/spot/${s.id}` }, s.name)))),
      h('div', { class: 'small' }, `🎁 制覇ボーナス：${r.coupon}`));
    // 選択中のカードが見えるようにスクロール
    const active = scroller.querySelector('.route-chip.active');
    if (active && active.scrollIntoView) requestAnimationFrame(() => active.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  draw();

  return h('section', { class: 'card route-card' },
    h('h2', {}, '🧭 回遊ルート'),
    h('p', { class: 'small muted' }, `同じ月の中でルートのスポットをすべて回ると「制覇」（毎月 1 回まで）。${y}年${m}月・通算 ${me.completions} 周`),
    scroller, detail);
}

// ---------------- イベント（季節のイベント） ----------------
async function renderEvents() {
  await refreshMe();
  let month = currentMonth();
  const chips = h('div', { class: 'month-chips', role: 'tablist', 'aria-label': '月を選ぶ' });
  const list = h('div', {});

  async function load() {
    chips.replaceChildren(...Array.from({ length: 12 }, (_, i) => i + 1).map((m) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(m === month),
      class: `chip ${m === month ? 'active' : ''} ${m === currentMonth() ? 'now' : ''}`,
      onclick: () => { month = m; load(); },
    }, `${m}月`)));
    const data = await api('GET', `/api/seasonal?month=${month}`);
    const s = season(month);
    list.replaceChildren(
      h('div', { class: `season-strip season-${s.key}` }, `${s.icon} ${month}月の季節のイベント${month === currentMonth() ? '（今月）' : ''}`),
      data.items.length ? h('div', { class: 'cards' }, data.items.map(itemCard)) : emptyNote('この月の季節のイベントはまだありません'));
  }
  view.replaceChildren(h('h1', { class: 'page-title' }, 'イベント'), h('p', { class: 'muted small' }, '気になる季節のイベントは「次やりたい」に保存しておきましょう。その月になったらお知らせします。'), chips, list);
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
    } catch (e) {
      btn.disabled = false;
      toast(e.message, 'error');
    }
  });
  return btn;
}

function itemCard(i) {
  return h('article', { class: 'card item-card' },
    h('div', { class: 'item-head' },
      i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null,
      h('span', { class: 'badge' }, `${i.month}月`)),
    h('h3', {}, i.title),
    i.description ? h('p', {}, i.description) : null,
    h('div', { class: 'item-foot' },
      h('a', { href: `#/spot/${i.spotId}`, class: 'small' }, `📍 ${i.spotName}`),
      wishButton(i)),
    i.businessName ? h('div', { class: 'small muted' }, `発信：${i.businessName}`) : null);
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
    } catch (e) { toast(e.message, 'error'); }
  });

  view.replaceChildren(
    h('a', { href: '#/events', class: 'back' }, '← イベント'),
    h('section', { class: 'card spot-head' },
      h('div', { class: `stamp stamp-${s.stage}`, 'aria-hidden': 'true' }, STAMP_ICONS[s.stage]),
      h('h1', {}, s.name),
      h('p', {}, s.description),
      h('div', { class: 'small muted' }, `事業者：${s.businessName || '―'}`),
      h('div', { class: 'stamp-status' },
        s.stage > 0 ? `スタンプ「${stages[s.stage - 1].name}」・来訪 ${s.visits} 回` : 'まだ来訪していません',
        next ? h('div', { class: 'small muted' }, `あと ${next.visits - s.visits} 回で「${next.name}」に成長`) : h('div', { class: 'small' }, '最高段階まで育ちました！'),
        s.lastVisit ? h('div', { class: 'small muted' }, `前回の来訪：${fmtDate(s.lastVisit)}`) : null)),
    h('section', { class: 'card' },
      h('h2', {}, 'このスポットの季節のイベント'),
      s.items.length ? h('ul', { class: 'list' }, s.items.map((i) => h('li', { class: i.month === currentMonth() ? 'now' : '' },
        h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${i.month}月`), i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null),
        h('strong', {}, i.title),
        i.description ? h('div', { class: 'small muted' }, i.description) : null,
        wishButton({ ...i, wished: wishedItemIds.has(i.id) })))) : emptyNote('まだ登録されていません')),
    h('section', { class: 'card' },
      h('h2', {}, '自分だけの「次はこれをしたい」'),
      freeForm));
}

// ---------------- 来訪記録 ----------------
async function renderCheckin() {
  const spots = await api('GET', '/api/checkin/demo-spots');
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
  const demoBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, 'デモ用チェックイン');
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

  view.replaceChildren(
    h('h1', { class: 'page-title' }, '来訪の記録'),
    h('section', { class: 'card' }, camMsg, h('div', { class: 'qr-frame' }, video), status, fallback, camBtn),
    h('section', { class: 'card' },
      h('h2', {}, 'カメラが使えないとき'),
      h('p', { class: 'small muted' }, 'QR コードの下に書かれたコードを入力してください。'),
      codeForm),
    h('section', { class: 'card demo-box' },
      h('h2', {}, 'デモ用'),
      h('p', { class: 'small muted' }, '現地にいなくても、スポットを選んで来訪を記録できます（デモ版のみ）。'),
      h('div', { class: 'inline-form' }, demoSel, demoBtn)),
    h('p', { class: 'small muted center' }, `記録される日付：${fmtDate(me.date)}${me.isDemoDate ? '（デモ用の日付）' : ''}`));
  startCam();
}

function celebrate(r) {
  const stageName = r.stageName || '';
  const parts = [
    h('div', { class: `stamp stamp-big stamp-${r.stage} pop`, 'aria-hidden': 'true' }, STAMP_ICONS[r.stage]),
    h('h2', { id: 'modal-title' }, r.stageUp ? (r.visits === 1 ? 'はじめてのスタンプ！' : 'スタンプが成長しました！') : '来訪を記録しました'),
    h('p', {}, `${r.spot.name}`),
    h('p', { class: 'small muted' }, `来訪 ${r.visits} 回目・スタンプ「${stageName}」${r.locationKnown ? '' : '（位置不明で記録）'}`),
  ];
  for (const c of r.completedRoutes) {
    parts.push(h('div', { class: 'route-done' }, `🧭 回遊ルート「${c.name}」を今月制覇しました！`));
  }
  if (r.rewards.length) {
    parts.push(h('h3', {}, '獲得したボーナス'));
    for (const w of r.rewards) parts.push(couponTicket(w));
  }
  if (r.rankUp) {
    parts.push(h('div', { class: 'rank-up' }, `✦ アプリが「${r.rankName}」仕様になりました ✦`));
  }
  if (r.rewards.length) parts.push(h('a', { class: 'btn btn-ghost btn-block', href: '#/rewards', onclick: closeModal }, '🎁 特典を見る'));
  openModal(...parts);
}

function couponTicket(w, extra) {
  return h('div', { class: `ticket ${w.used ? 'used' : ''}` },
    h('div', { class: 'ticket-kind' }, w.kind === 'route' ? '回遊ボーナス' : '再訪ボーナス'),
    h('div', { class: 'ticket-title' }, `称号：${w.title}`),
    h('div', { class: 'ticket-coupon' }, `🎁 ${w.coupon}`),
    extra || null);
}

// ---------------- 特典 ----------------
async function renderRewards() {
  const pp = await api('GET', '/api/passport');
  me = pp.me;
  applyRank();
  const unused = pp.rewards.filter((w) => !w.used);
  const used = pp.rewards.filter((w) => w.used);

  const ticketWithButton = (w) => {
    if (w.used) return couponTicket(w, h('div', { class: 'small muted' }, '使用済み'));
    const btn = h('button', { type: 'button', class: 'btn btn-small btn-accent' }, '使用済みにする');
    btn.addEventListener('click', async () => {
      if (!confirm(`「${w.coupon}」を使用済みにしますか？\nお店の方に画面を見せてから押してください。`)) return;
      try {
        await api('POST', `/api/rewards/${w.id}/use`);
        toast('使用済みにしました', 'success');
        renderRewards();
      } catch (e) { toast(e.message, 'error'); }
    });
    return couponTicket(w, btn);
  };

  view.replaceChildren(
    h('h1', { class: 'page-title' }, '特典'),
    h('p', { class: 'muted small' }, 'スタンプの成長や回遊ルートの制覇でもらえる、事業者からの特典です。お店で画面を見せて使ってください。'),
    h('section', { class: 'card' },
      h('h2', {}, `使える特典（${unused.length}）`),
      unused.length ? h('div', { class: 'tickets' }, unused.map(ticketWithButton)) : emptyNote('来訪してスタンプを育てると特典がもらえます')),
    used.length ? h('section', { class: 'card' },
      h('h2', {}, `使用済み（${used.length}）`),
      h('div', { class: 'tickets' }, used.map(ticketWithButton))) : '');
}

// ---------------- マイパスポート ----------------
async function renderPassport() {
  const [pp, wishes] = await Promise.all([api('GET', '/api/passport'), api('GET', '/api/wishes')]);
  me = pp.me;
  applyRank();
  const stages = me.stampStages;

  // 称号は名前だけの一覧（古い順）
  const titles = [...pp.rewards].sort((a, b) => a.id - b.id);
  const titleList = titles.length
    ? h('ul', { class: 'title-list' }, titles.map((w) => h('li', { class: `title-${w.kind}` },
      h('span', { 'aria-hidden': 'true' }, w.kind === 'route' ? '🧭' : '🏅'), w.title)))
    : emptyNote('来訪すると称号がもらえます');

  const wishList = wishes.length ? h('ul', { class: 'list' }, wishes.map((w) => {
    const doneBtn = h('button', { type: 'button', class: 'btn btn-small btn-ghost' }, w.done ? '戻す' : 'かなえた');
    doneBtn.addEventListener('click', async () => {
      try { await api('PATCH', `/api/wishes/${w.id}`, { done: !w.done }); renderPassport(); } catch (e) { toast(e.message, 'error'); }
    });
    const delBtn = h('button', { type: 'button', class: 'btn btn-small btn-link' }, '削除');
    delBtn.addEventListener('click', async () => {
      if (!confirm('この「次やりたい」を削除しますか？')) return;
      try { await api('DELETE', `/api/wishes/${w.id}`); renderPassport(); } catch (e) { toast(e.message, 'error'); }
    });
    return h('li', { class: w.done ? 'done' : (w.month === currentMonth() ? 'now' : '') },
      h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${w.month}月`), w.done ? h('span', { class: 'badge badge-done' }, 'かなえた') : null),
      h('strong', {}, w.itemTitle || w.memo),
      h('div', { class: 'small muted' }, w.spotName, w.itemTitle && w.memo ? ` ― ${w.memo}` : ''),
      h('div', { class: 'row-actions' }, doneBtn, delBtn));
  })) : emptyNote('イベントから「次やりたい」を保存しましょう');

  view.replaceChildren(
    h('section', { class: 'passport-cover' },
      h('div', { class: 'cover-crest', 'aria-hidden': 'true' }, '✦'),
      h('div', { class: 'cover-title' }, '旅の続きパスポート'),
      h('div', { class: 'cover-name' }, me.nickname),
      h('div', { class: 'cover-rank' }, me.rank > 0 ? `${me.rankName}仕様` : 'はじめての旅'),
      h('div', { class: 'small' }, `回遊 ${me.completions} 周`)),
    h('section', { class: 'card' },
      h('h2', {}, 'スタンプ'),
      h('div', { class: 'stamp-grid' }, pp.spots.map((s) => h('a', { href: `#/spot/${s.id}`, class: 'stamp-cell' },
        h('div', { class: `stamp stamp-${s.stage}`, 'aria-hidden': 'true' }, STAMP_ICONS[s.stage]),
        h('div', { class: 'stamp-name' }, s.name),
        h('div', { class: 'small muted' }, s.stage > 0 ? `${stages[s.stage - 1].name}・${s.visits}回` : '未訪問'))))),
    h('section', { class: 'card' }, h('h2', {}, `集めた称号（${titles.length}）`), titleList),
    h('section', { class: 'card' }, h('h2', {}, '次はこれをしたい'), wishList),
    h('section', { class: 'card' },
      h('h2', {}, '来訪の記録'),
      pp.visits.length ? h('ul', { class: 'list compact' }, pp.visits.map((v) => h('li', {},
        h('span', {}, fmtDate(v.date)), ' ', h('strong', {}, v.spotName),
        v.locationKnown ? null : h('span', { class: 'small muted' }, '（位置不明）')))) : emptyNote('まだ記録がありません')));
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
      h('p', { class: 'small muted' }, '季節のイベント・お知らせ・来訪記録・回遊の月ごとの集計は、この日付で動きます。この設定はあなただけに反映されます。'),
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
document.getElementById('logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout'); } catch { /* 無視 */ }
  me = null;
  document.body.dataset.rank = '0';
  location.hash = '#/login';
});
window.addEventListener('hashchange', route);
if (!location.hash) location.hash = '#/home';
route();
