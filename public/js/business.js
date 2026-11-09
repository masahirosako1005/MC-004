// 事業者画面（認証なしのデモ機能）：発信と実績／ダッシュボード／店頭掲示用 QR
import qrcode from '../vendor/qrcode.mjs';
import { h, api, toast, store, emptyNote } from './util.js';
import { QR_PREFIX } from './qr.js';

const TABS = [
  { key: 'post', label: '発信' },
  { key: 'dash', label: 'ダッシュボード' },
  { key: 'qr', label: 'QRコード' },
];
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function qrImage(code) {
  const qr = qrcode(0, 'M');
  qr.addData(QR_PREFIX + code);
  qr.make();
  return h('img', { src: qr.createDataURL(6, 2), alt: `QRコード ${code}`, class: 'qr-img', width: 180, height: 180 });
}

const ymLabel = (ym) => { const [y, m] = ym.split('-').map(Number); return `${y}年${m}月`; };
// 目盛り：月の数字だけ（年は表とツールチップで示す）
const shortYm = (ym) => String(Number(ym.split('-')[1]));
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '―');

// ---------------- グラフ部品（1 系列の棒グラフ。値は表でも見られる） ----------------
function statTile(label, value, note) {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), note ? h('div', { class: 'stat-note' }, note) : null);
}

function dataTable(head, rows) {
  return h('details', { class: 'data-table' },
    h('summary', {}, '表で見る'),
    h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', {}, c))))))));
}

/** 縦棒グラフ：data = [{ label, value, tip }] */
function columnChart(title, data, unit, tableHead) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const peak = data.reduce((a, d) => (d.value > a.value ? d : a), data[0] || { value: 0 });
  const bars = h('div', { class: 'cols', role: 'img', 'aria-label': `${title}のグラフ` }, data.map((d) => {
    const bar = h('div', { class: 'col-bar' });
    bar.style.height = `${(d.value / max) * 100}%`;
    const tip = d.tip || `${d.label}：${d.value}${unit}`;
    return h('div', { class: 'col', tabindex: 0, title: tip, 'data-tip': tip },
      h('div', { class: 'col-track' }, bar),
      h('div', { class: 'col-label' }, d.label));
  }));
  return h('section', { class: 'chart' },
    h('h3', {}, title),
    h('div', { class: 'chart-meta' }, peak && peak.value > 0 ? `最大：${peak.tip || `${peak.label} ${peak.value}${unit}`}` : 'データがありません'),
    bars,
    dataTable(tableHead || ['区分', `値（${unit}）`], data.map((d) => [d.tipLabel || d.label, d.value])));
}

/** 横棒（割合）：list = [{ label, count }] */
function shareBars(title, list) {
  const total = list.reduce((a, x) => a + x.count, 0);
  return h('section', { class: 'chart' },
    h('h3', {}, title),
    total ? h('ul', { class: 'hbars' }, list.map((x) => {
      const fill = h('div', { class: 'hbar-fill' });
      fill.style.width = `${(x.count / total) * 100}%`;
      return h('li', { title: `${x.label}：${x.count}人（${pct(x.count, total)}）` },
        h('div', { class: 'hbar-head' }, h('span', {}, x.label), h('span', { class: 'hbar-val' }, `${x.count}人・${pct(x.count, total)}`)),
        h('div', { class: 'hbar-track' }, fill));
    })) : emptyNote('データがありません'));
}

// ---------------- 画面 ----------------
export async function renderBusiness(view) {
  const businesses = await api('GET', '/api/biz/businesses');
  if (!businesses.length) { view.replaceChildren(emptyNote('事業者が登録されていません')); return; }
  let bid = Number(store.get('biz:selected')) || businesses[0].id;
  if (!businesses.some((b) => b.id === bid)) bid = businesses[0].id;
  let tab = TABS.some((t) => t.key === store.get('biz:tab')) ? store.get('biz:tab') : 'post';
  let period = { from: '', to: '' }; // 空 = 直近 12 か月

  const sel = h('select', { 'aria-label': '事業者を選ぶ' }, businesses.map((b) => h('option', { value: b.id, selected: b.id === bid }, b.name)));
  sel.addEventListener('change', () => { bid = Number(sel.value); store.set('biz:selected', String(bid)); load(); });
  const tabBar = h('div', { class: 'seg', role: 'tablist', 'aria-label': '事業者画面の切り替え' });
  const body = h('div', {});

  function drawTabs() {
    tabBar.replaceChildren(...TABS.map((t) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(t.key === tab), class: t.key === tab ? 'active' : '',
      onclick: () => { tab = t.key; store.set('biz:tab', tab); drawTabs(); load(); },
    }, t.label)));
  }

  async function load() {
    body.replaceChildren(h('div', { class: 'loading' }, '読み込み中…'));
    try {
      if (tab === 'post') await renderPost();
      else if (tab === 'dash') await renderDash();
      else await renderQr();
    } catch (e) {
      body.replaceChildren(h('div', { class: 'card error' }, e.message));
    }
  }

  // ---- 発信と実績 ----
  async function renderPost() {
    const [spots, items] = await Promise.all([api('GET', `/api/biz/${bid}/spots`), api('GET', `/api/biz/${bid}/items`)]);
    const spotSel = h('select', { required: true }, spots.map((s) => h('option', { value: s.id }, s.name)));
    const monthSel = h('select', {}, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1 }, `${i + 1}月`)));
    const title = h('input', { type: 'text', maxlength: 50, required: true, placeholder: '例：秋限定 栗のパフェ' });
    const desc = h('textarea', { maxlength: 300, rows: 3, placeholder: 'イベントの説明（300文字まで）' });
    const limited = h('input', { type: 'checkbox' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const form = h('form', { class: 'form', novalidate: true },
      h('label', { class: 'field' }, 'スポット', spotSel),
      h('label', { class: 'field' }, '月', monthSel),
      h('label', { class: 'field' }, 'タイトル（50文字まで）', title),
      h('label', { class: 'field' }, '説明', desc),
      h('label', { class: 'check' }, limited, ' 季節限定として表示する'),
      err,
      h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, '発信する'));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      if (!title.value.trim()) { err.textContent = 'タイトルを入力してください'; return; }
      try {
        await api('POST', `/api/biz/${bid}/items`, {
          spotId: Number(spotSel.value), month: Number(monthSel.value),
          title: title.value, description: desc.value, isLimited: limited.checked,
        });
        toast('季節のイベントを発信しました', 'success');
        load();
      } catch (e) { err.textContent = e.message; }
    });

    const list = items.length ? h('ul', { class: 'list' }, items.map((i) => {
      const del = h('button', { type: 'button', class: 'btn btn-small btn-link' }, '削除');
      del.addEventListener('click', async () => {
        if (!confirm(`「${i.title}」を削除しますか？`)) return;
        try { await api('DELETE', `/api/biz/${bid}/items/${i.id}`); toast('削除しました'); load(); } catch (e) { toast(e.message, 'error'); }
      });
      return h('li', {},
        h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${i.month}月`), i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null),
        h('strong', {}, i.title), h('div', { class: 'small muted' }, i.spotName),
        i.description ? h('div', { class: 'small' }, i.description) : null,
        h('div', { class: 'kpis' },
          h('span', { class: 'kpi', title: '「次やりたい」に保存した人数（かなえた人を含む）' }, '保存 ', h('b', {}, i.saves), '人'),
          h('span', { class: 'kpi', title: 'このスポットに、イベントの月に来訪した数' }, '訪問 ', h('b', {}, i.visits), '回'),
          h('span', { class: 'kpi kpi-main', title: '訪問のうち、このイベントを保存していた人の人数' }, '誘致 ', h('b', {}, i.attracted), '人')),
        h('div', { class: 'row-actions' }, del));
    })) : emptyNote('まだ発信していません');

    body.replaceChildren(
      h('section', { class: 'card' }, h('h2', {}, '季節のイベントを発信する'), form),
      h('section', { class: 'card' },
        h('h2', {}, '発信中の季節のイベント'),
        h('p', { class: 'small muted' }, '保存＝「次やりたい」に保存した人数／訪問＝イベントの月にスポットへ来訪した数／誘致＝訪問のうち保存していた人の人数（全期間）'),
        list));
  }

  // ---- ダッシュボード ----
  async function renderDash() {
    const q = period.from && period.to ? `?from=${period.from}&to=${period.to}` : '';
    const d = await api('GET', `/api/biz/${bid}/dashboard${q}`);
    period = { ...d.period };

    const fromIn = h('input', { type: 'month', value: d.period.from, 'aria-label': '開始月' });
    const toIn = h('input', { type: 'month', value: d.period.to, 'aria-label': '終了月' });
    const pForm = h('form', { class: 'period-form' },
      h('label', {}, '開始', fromIn), h('span', { 'aria-hidden': 'true' }, '〜'), h('label', {}, '終了', toIn),
      h('button', { type: 'submit', class: 'btn btn-primary btn-small' }, '表示'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => { period = { from: '', to: '' }; load(); } }, '直近12か月'));
    pForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!fromIn.value || !toIn.value) { toast('開始月と終了月を選んでください', 'error'); return; }
      if (fromIn.value > toIn.value) { toast('開始月は終了月より前にしてください', 'error'); return; }
      period = { from: fromIn.value, to: toIn.value };
      load();
    });

    const s = d.summary;
    const summary = h('div', { class: 'stats' },
      statTile('来訪数', `${s.visits}回`),
      statTile('来訪者数', `${s.visitors}人`),
      statTile('新規来訪者', `${s.newVisitors}人`, '初めての来訪が期間内'),
      statTile('再訪率', `${s.repeatRate}%`, '通算2回以上の人の割合'));

    const monthly = columnChart('来訪の推移（月別）',
      d.monthly.map((m) => ({ label: shortYm(m.month), tipLabel: ymLabel(m.month), value: m.visits, tip: `${ymLabel(m.month)}：来訪 ${m.visits}回・来訪者 ${m.visitors}人・初回 ${m.firstVisits}回` })), '回',
      ['月', '来訪数（回）']);

    const mix = h('section', { class: 'chart' },
      h('h3', {}, '来訪の内訳（初回／再訪）'),
      (() => {
        const total = s.firstVisits + s.repeatVisits;
        if (!total) return emptyNote('データがありません');
        const a = h('div', { class: 'split-a', title: `初回 ${s.firstVisits}回（${pct(s.firstVisits, total)}）` });
        const b = h('div', { class: 'split-b', title: `再訪 ${s.repeatVisits}回（${pct(s.repeatVisits, total)}）` });
        a.style.width = `${(s.firstVisits / total) * 100}%`;
        b.style.width = `${(s.repeatVisits / total) * 100}%`;
        return h('div', {}, h('div', { class: 'split' }, a, b),
          h('div', { class: 'split-legend' },
            h('span', {}, h('i', { class: 'sw sw-a' }), `初回 ${s.firstVisits}回（${pct(s.firstVisits, total)}）`),
            h('span', {}, h('i', { class: 'sw sw-b' }), `再訪 ${s.repeatVisits}回（${pct(s.repeatVisits, total)}）`)));
      })());

    const stages = columnChart('来訪回数ごとの人数（スタンプ段階）',
      d.stages.map((x) => ({ label: x.name, value: x.people, tip: `${x.name}（通算${x.minVisits}回〜）：${x.people}人` })), '人',
      ['段階', '人数（人）']);

    const events = h('section', { class: 'chart' },
      h('h3', {}, 'イベント別の反応（期間内）'),
      d.events.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'ev-table' },
        h('thead', {}, h('tr', {}, ['イベント', '保存', '訪問', '誘致', '誘致率'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, d.events.map((e) => h('tr', {},
          h('th', { scope: 'row' }, h('span', { class: 'badge' }, `${e.month}月`), ' ', e.title),
          h('td', {}, `${e.saves}人`), h('td', {}, `${e.visits}回`), h('td', {}, `${e.attracted}人`),
          h('td', {}, pct(e.attracted, e.saves))))))) : emptyNote('発信中のイベントがありません'),
      h('p', { class: 'small muted' }, '誘致率＝誘致した人数 ÷ 保存した人数'));

    const rewards = h('section', { class: 'chart' },
      h('h3', {}, '特典（自店の再訪ボーナス）'),
      h('div', { class: 'stats' },
        statTile('発行数', `${d.rewards.issued}件`), statTile('使用数', `${d.rewards.used}件`), statTile('使用率', `${d.rewards.useRate}%`)));

    const legacy = columnChart('参考：地域全体の特典獲得（既存アプリ）',
      d.legacyRewards.map((m) => ({ label: shortYm(m.month), tipLabel: ymLabel(m.month), value: m.count, tip: `${ymLabel(m.month)}：${m.count}件` })), '件',
      ['月', '件数（件）']);

    const weekday = columnChart('曜日別の来訪', d.weekday.map((v, i) => ({ label: WEEKDAYS[i], value: v, tip: `${WEEKDAYS[i]}曜日：${v}回` })), '回', ['曜日', '来訪数（回）']);
    const hour = columnChart('時間帯別の来訪', d.hour.map((v, i) => ({ label: i % 3 === 0 ? String(i) : '', tipLabel: `${i}時台`, value: v, tip: `${i}時台：${v}回` })), '回', ['時間帯', '来訪数（回）']);

    const routes = h('section', { class: 'chart' },
      h('h3', {}, '自店を含む回遊ルートの制覇'),
      d.routes.length ? h('ul', { class: 'list compact' }, d.routes.map((r) => h('li', {},
        h('strong', {}, r.name), h('div', { class: 'small muted' }, `制覇 ${r.completions}回・${r.people}人`)))) : emptyNote('自店を含むルートはありません'));

    body.replaceChildren(
      h('section', { class: 'card' },
        h('h2', {}, 'ダッシュボード'),
        h('p', { class: 'small muted' }, `${ymLabel(d.period.from)}〜${ymLabel(d.period.to)}の実績です。数字は集計値のみで、個人は分かりません。`),
        pForm, summary),
      h('section', { class: 'card' }, monthly, mix, stages),
      h('section', { class: 'card' }, events),
      h('section', { class: 'card' },
        h('h2', {}, '来訪者の属性'),
        h('p', { class: 'small muted' }, '3人未満の区分は「その他」にまとめています。'),
        shareBars('性別', d.attributes.gender), shareBars('年代', d.attributes.ageGroup), shareBars('居住地域', d.attributes.region)),
      h('section', { class: 'card' }, weekday, hour),
      h('section', { class: 'card' }, rewards, legacy),
      h('section', { class: 'card' }, routes));
  }

  // ---- QR コード ----
  async function renderQr() {
    const spots = await api('GET', `/api/biz/${bid}/spots`);
    const qrs = h('div', { class: 'qr-list print-area' }, spots.map((s) => h('div', { class: 'qr-card' },
      qrImage(s.code),
      h('div', { class: 'qr-spot' }, s.name),
      h('div', { class: 'qr-code-text' }, `コード：${s.code}`),
      h('div', { class: 'small' }, '旅の続きパスポートで読み取ってスタンプを集めよう'))));
    body.replaceChildren(h('section', { class: 'card' },
      h('h2', {}, '店頭掲示用 QR コード'),
      h('p', { class: 'small muted' }, '印刷して店頭に掲示すると、来訪者がスタンプを獲得できます。'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => window.print() }, '🖨 QR コードを印刷'),
      qrs));
  }

  drawTabs();
  view.replaceChildren(
    h('div', { class: 'notice' }, 'デモ機能：事業者画面は認証なしで使えます（本番では事業者のログインが必要です）'),
    h('h1', { class: 'page-title' }, '事業者画面'),
    h('label', { class: 'field' }, '事業者', sel),
    tabBar,
    body,
    h('p', { class: 'center small' }, h('a', { href: '#/home' }, '利用者画面へ戻る')));
  await load();
}
