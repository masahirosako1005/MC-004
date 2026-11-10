// 事業者画面（認証なしのデモ機能）：発信と実績／ダッシュボード（分析と次の一手）／店頭掲示用 QR
import qrcode from '../vendor/qrcode.mjs';
import { h, api, toast, store, emptyNote, bizCode, openModal, closeModal } from './util.js';
import { QR_PREFIX } from './qr.js';
import { renderPostTab } from './postTab.js';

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
const shortYm = (ym) => String(Number(ym.split('-')[1]));
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '―');
/** 広い画面で横いっぱいに使うグラフの印 */
const wide = (el) => { el.classList.add('wide'); return el; };

// ---------------- グラフ部品（1 系列。値は表でも見られる） ----------------
/** dir = 'up' | 'down' を渡すと、補足を増減の色と矢印つきで表示する */
function statTile(label, value, note, dir) {
  const arrow = dir === 'up' ? '▲ ' : dir === 'down' ? '▼ ' : '';
  return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value),
    note ? h('div', { class: `stat-note${dir ? ` ${dir}` : ''}` }, arrow + note) : null);
}

function dataTable(head, rows) {
  return h('details', { class: 'data-table' },
    h('summary', {}, '表で見る'),
    h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', {}, c)))))))));
}

/** 縦棒グラフ：data = [{ label, value, tip, row, prev }]。prev があれば比較用の薄い棒を左に並べる（legend = [比較の名前, 本体の名前]） */
function columnChart(title, data, unit, tableHead, legend) {
  const paired = data.some((d) => d.prev !== undefined);
  const max = Math.max(1, ...data.map((d) => Math.max(d.value, d.prev || 0)));
  const peak = data.reduce((a, d) => (d.value > a.value ? d : a), data[0] || { value: 0 });
  const bars = h('div', { class: `cols${paired ? ' cols-paired' : ''}`, role: 'img', 'aria-label': `${title}のグラフ` }, data.map((d) => {
    const bar = h('div', { class: 'col-bar' });
    bar.style.height = `${(d.value / max) * 100}%`;
    let prevBar = null;
    if (paired) {
      prevBar = h('div', { class: 'col-bar col-prev' });
      prevBar.style.height = `${((d.prev || 0) / max) * 100}%`;
    }
    const tip = d.tip || `${d.label}：${d.value}${unit}`;
    return h('div', { class: 'col', tabindex: 0, title: tip, 'data-tip': tip },
      h('div', { class: 'col-track' }, prevBar, bar),
      h('div', { class: 'col-label' }, d.label));
  }));
  return h('section', { class: 'chart' },
    h('h3', {}, title),
    h('div', { class: 'chart-meta' }, peak && peak.value > 0 ? `最大：${peak.tip || `${peak.label} ${peak.value}${unit}`}` : 'データがありません'),
    paired && legend ? h('div', { class: 'split-legend chart-legend' },
      h('span', {}, h('i', { class: 'sw sw-b' }), legend[1]), h('span', {}, h('i', { class: 'sw sw-prev' }), legend[0])) : null,
    bars,
    dataTable(tableHead || ['区分', `値（${unit}）`], data.map((d) => d.row || [d.tipLabel || d.label, d.value])));
}

/** 横棒（割合）：list = [{ label, count }] */
function shareBars(title, list, unit = '人') {
  const total = list.reduce((a, x) => a + x.count, 0);
  return h('section', { class: 'chart' },
    title ? h('h3', {}, title) : null,
    total ? h('ul', { class: 'hbars' }, list.map((x) => {
      const fill = h('div', { class: 'hbar-fill' });
      fill.style.width = `${(x.count / total) * 100}%`;
      return h('li', { title: `${x.label}：${x.count}${unit}（${pct(x.count, total)}）` },
        h('div', { class: 'hbar-head' }, h('span', {}, x.label), h('span', { class: 'hbar-val' }, `${x.count}${unit}・${pct(x.count, total)}`)),
        h('div', { class: 'hbar-track' }, fill));
    })) : emptyNote('データがありません'));
}

/** 割合の横棒（値そのものが % のもの）：list = [{ label, rate, note }] */
function rateBars(list) {
  return h('ul', { class: 'hbars' }, list.map((x) => {
    const fill = h('div', { class: 'hbar-fill' });
    fill.style.width = `${Math.min(100, x.rate)}%`;
    return h('li', { title: `${x.label}：${x.rate}%` },
      h('div', { class: 'hbar-head' }, h('span', {}, x.label), h('span', { class: 'hbar-val' }, `${x.rate}%${x.note ? `・${x.note}` : ''}`)),
      h('div', { class: 'hbar-track' }, fill));
  }));
}

// ---------------- 画面 ----------------
export async function renderBusiness(view) {
  const businesses = await api('GET', '/api/biz/businesses');
  if (!businesses.length) { view.replaceChildren(emptyNote('事業者が登録されていません')); return; }
  let bid = Number(store.get('biz:selected')) || businesses[0].id;
  if (!businesses.some((b) => b.id === bid)) bid = businesses[0].id;
  let tab = TABS.some((t) => t.key === store.get('biz:tab')) ? store.get('biz:tab') : 'post';
  let period = { from: '', to: '' }; // 空 = 直近 12 か月
  let prefill = null; // 「次の一手」から開いたときの { month } または { noticeItemId }

  const sel = h('select', { 'aria-label': '事業者を選ぶ' }, businesses.map((b) => h('option', { value: b.id, selected: b.id === bid }, b.name)));
  sel.addEventListener('change', () => { bid = Number(sel.value); store.set('biz:selected', String(bid)); load(); });

  /** 事業者コード（S3）：未入力または誤りなら入力を求める。確認できたら true */
  async function ensureCode() {
    const biz = businesses.find((x) => x.id === bid);
    if (!biz || !biz.needsCode) return true;
    if (bizCode.get(bid)) {
      try { await api('GET', `/api/biz/${bid}/verify`); return true; } catch { bizCode.set(bid, ''); }
    }
    return new Promise((resolve) => {
      const input = h('input', { type: 'text', inputmode: 'numeric', maxlength: 12, autocomplete: 'off', 'aria-label': '事業者コード', value: biz.demoCode || '' });
      const err = h('p', { class: 'form-error', role: 'alert' });
      const ok = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, '確認する');
      ok.addEventListener('click', async () => {
        err.textContent = '';
        bizCode.set(bid, input.value.trim());
        try { await api('GET', `/api/biz/${bid}/verify`); closeModal(); resolve(true); } catch (e) { bizCode.set(bid, ''); err.textContent = e.message; }
      });
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ok.click(); });
      openModal(
        h('h2', { id: 'modal-title' }, '事業者コード'),
        h('p', { class: 'small muted' }, `${biz.name} の操作には事業者コードが必要です。${biz.demoCode ? 'デモ版のため、コードをあらかじめ入れています。' : ''}`),
        h('label', { class: 'field left' }, '6 桁のコード', input), err, ok);
      document.getElementById('modal-close').onclick = () => { closeModal(); resolve(false); };
    });
  }
  const tabBar = h('div', { class: 'seg', role: 'tablist', 'aria-label': '事業者画面の切り替え' });
  const body = h('div', {});

  function drawTabs() {
    tabBar.replaceChildren(...TABS.map((t) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(t.key === tab), class: t.key === tab ? 'active' : '',
      onclick: () => { goTab(t.key); },
    }, t.label)));
  }
  function goTab(key, pf = null) {
    tab = key;
    prefill = pf;
    store.set('biz:tab', tab);
    drawTabs();
    load();
  }

  async function load() {
    body.replaceChildren(h('div', { class: 'loading' }, '読み込み中…'));
    if (!(await ensureCode())) {
      body.replaceChildren(h('div', { class: 'card' }, h('p', {}, '事業者コードを入力すると、発信やダッシュボードを使えます。'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: load }, 'コードを入力する')));
      return;
    }
    try {
      if (tab === 'post') await renderPost();
      else if (tab === 'dash') await renderDash();
      else await renderQr();
    } catch (e) {
      body.replaceChildren(h('div', { class: 'card error' }, e.message));
    }
  }

  // ======== 発信（postTab.js） ========
  async function renderPost() {
    const pf = prefill;
    prefill = null;
    await renderPostTab(body, bid, pf, load);
  }

  // ======== ダッシュボード ========
  async function renderDash() {
    const q = period.from && period.to ? `?from=${period.from}&to=${period.to}` : '';
    const d = await api('GET', `/api/biz/${bid}/dashboard${q}`);
    const ins = d.insights;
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
    const dirOf = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : undefined);
    const signed = (n) => `${n > 0 ? '+' : ''}${n}`;
    const yoyText = ins.yoy.changeRate === null ? '前年データなし' : `前年同期比 ${signed(ins.yoy.changeRate)}%`;
    const repeatDiff = Math.round((s.repeatRate - ins.regional.region.repeatRate) * 10) / 10;
    const summary = h('div', { class: 'stats' },
      statTile('来訪数', `${s.visits}回`, yoyText, ins.yoy.changeRate === null ? undefined : dirOf(ins.yoy.changeRate)),
      statTile('来訪者数', `${s.visitors}人`),
      statTile('新規来訪者', `${s.newVisitors}人`, '初めての来訪が期間内'),
      statTile('再訪率', `${s.repeatRate}%`, `地域平均 ${ins.regional.region.repeatRate}%（${signed(repeatDiff)}pt）`, dirOf(repeatDiff)));

    // --- 気づきと次の一手 ---
    const insightCard = (c) => {
      const act = c.action ? h('button', { type: 'button', class: 'btn btn-small btn-accent' }, c.action.label) : null;
      if (act) {
        act.addEventListener('click', () => {
          if (c.action.type === 'notice') goTab('post', { noticeItemId: c.action.itemId, noticeTarget: c.action.target || 'savers' });
          else goTab('post', { month: c.action.month || null });
        });
      }
      return h('article', { class: `insight insight-${c.level}` },
        h('div', { class: 'insight-icon', 'aria-hidden': 'true' }, c.icon),
        h('div', {}, h('h3', {}, c.title), h('p', {}, c.body), act));
    };
    const cards = ins.cards.length ? h('div', { class: 'insight-cards' }, ins.cards.map(insightCard)) : emptyNote('いまは特に気になる点はありません');

    // --- 見込み ---
    const fMax = Math.max(1, ...ins.forecast.map((f) => f.saving));
    const forecast = h('section', { class: 'chart' },
      h('h3', {}, '予約状況：「次やりたい」に保存中の人数（今月〜5か月先）'),
      h('ul', { class: 'forecast' }, ins.forecast.map((f) => {
        const fill = h('div', { class: 'hbar-fill' });
        fill.style.width = `${(f.saving / fMax) * 100}%`;
        return h('li', {},
          h('div', { class: 'hbar-head' }, h('strong', {}, ymLabel(f.month)), h('span', { class: 'hbar-val' }, f.items.length ? `保存中 ${f.saving}人・来訪見込み 約${f.expected}人` : '自店のイベントなし')),
          h('div', { class: 'hbar-track' }, fill),
          f.items.length ? h('div', { class: 'small muted' }, f.items.map((i) => `${i.title}（${i.saving}人・誘致率${i.rate}%）`).join('／')) : null);
      })),
      h('p', { class: 'small muted' }, '来訪見込み＝保存中の人数 × そのイベントのこれまでの誘致率'));

    const near = h('section', { class: 'chart' },
      h('h3', {}, 'あと1回で段階が上がる人'),
      h('div', { class: 'stats' }, ins.nearNext.filter((n) => n.stage >= 2).map((n) => statTile(`→「${n.name}」`, `${n.people}人`, `通算${n.visits}回目で到達`))),
      h('p', { class: 'small muted' }, '段階が上がると特典が出ます。「次に来たら特典」の後押しの対象です。'));
    const dormant = h('section', { class: 'chart' },
      h('h3', {}, 'しばらく来ていない常連'),
      h('div', { class: 'stats' }, statTile(`${ins.dormant.days}日以上 来訪なし`, `${ins.dormant.people}人`, '通算2回以上来訪した人')));

    // --- 誘致 ---
    const saversOf = new Map(ins.eventSavers.map((e) => [e.id, e]));
    const funnel = h('section', { class: 'chart' },
      h('h3', {}, '誘致のファネル（イベントごと）'),
      h('p', { class: 'small muted' }, '保存 → 誘致（イベントの月に来訪）→ 特典を使用 → その後も再訪。どこで減っているかを見ます。'),
      ins.funnel.length ? h('div', { class: 'funnels' }, ins.funnel.map((f) => {
        const steps = [['保存', f.saves], ['誘致', f.attracted], ['特典使用', f.used], ['再訪', f.revisit]];
        const sv = saversOf.get(f.id);
        return h('article', { class: 'funnel' },
          h('div', { class: 'funnel-title' }, h('span', { class: 'badge' }, `${f.month}月`), ' ', f.title),
          h('ol', { class: 'funnel-steps' }, steps.map(([label, n], k) => {
            const fill = h('div', { class: 'funnel-fill' });
            fill.style.width = `${f.saves ? (n / f.saves) * 100 : 0}%`;
            return h('li', { title: `${label}：${n}人` },
              h('span', { class: 'funnel-label' }, label),
              h('div', { class: 'funnel-track' }, fill),
              h('span', { class: 'funnel-val' }, `${n}人`, k > 0 ? h('small', {}, ` (${pct(n, steps[k - 1][1])})`) : null));
          })),
          sv && sv.total ? h('details', { class: 'data-table' }, h('summary', {}, `保存した人の属性（${sv.total}人）`),
            shareBars('年代', sv.ageGroup), shareBars('居住地域', sv.region)) : null);
      })) : emptyNote('発信中のイベントがありません'));

    const events = h('section', { class: 'chart' },
      h('h3', {}, 'イベント別の反応（期間内）'),
      d.events.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'ev-table' },
        h('thead', {}, h('tr', {}, ['イベント', '保存', '訪問', '誘致', '誘致率'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, d.events.map((e) => h('tr', {},
          h('th', { scope: 'row' }, h('span', { class: 'badge' }, `${e.month}月`), ' ', e.title),
          h('td', {}, `${e.saves}人`), h('td', {}, `${e.visits}回`), h('td', {}, `${e.attracted}人`),
          h('td', {}, pct(e.attracted, e.saves))))))) : emptyNote('発信中のイベントがありません'),
      h('p', { class: 'small muted' }, '誘致率＝誘致した人数 ÷ 保存した人数'));

    // カテゴリ別の反応（F-16-7）
    const byCat = new Map();
    for (const e of d.events) {
      const k = e.category || '未設定';
      const c = byCat.get(k) || { events: 0, saves: 0, attracted: 0, visits: 0 };
      c.events++; c.saves += e.saves; c.attracted += e.attracted; c.visits += e.visits;
      byCat.set(k, c);
    }
    const catRows = [...byCat.entries()].sort((a, b) => b[1].saves - a[1].saves);
    const categories = h('section', { class: 'chart' },
      h('h3', {}, 'カテゴリ別の反応（期間内）'),
      catRows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'ev-table' },
        h('thead', {}, h('tr', {}, ['カテゴリ', 'イベント', '保存', '訪問', '誘致率'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, catRows.map(([k, c]) => h('tr', {}, h('th', { scope: 'row' }, k),
          h('td', {}, `${c.events}件`), h('td', {}, `${c.saves}人`), h('td', {}, `${c.visits}回`), h('td', {}, pct(c.attracted, c.saves))))))) : emptyNote('データがありません'),
      h('p', { class: 'small muted' }, 'カテゴリは発信画面で設定できます。「未設定」はカテゴリを選んでいないイベントです。'));

    // 発信カレンダー
    const cMax = Math.max(1, ...ins.calendar.map((c) => c.avgVisits || 0));
    const calendar = h('section', { class: 'chart' },
      h('h3', {}, '発信カレンダー'),
      h('p', { class: 'small muted' }, '色が濃いほど来訪が多い月（期間内の月平均）。月を押すと、その月のイベントを発信できます。'),
      h('div', { class: 'cal' }, ins.calendar.map((c) => {
        const cell = h('button', { type: 'button', class: `cal-cell ${c.events ? 'has-event' : 'no-event'}`, title: `${c.month}月：イベント ${c.events}件・平均来訪 ${c.avgVisits ?? '―'}回` },
          h('span', { class: 'cal-m' }, `${c.month}月`),
          h('span', { class: 'cal-v' }, c.avgVisits === null ? '―' : `${c.avgVisits}回`),
          h('span', { class: 'cal-e' }, c.events ? `イベント${c.events}` : '発信なし'));
        cell.style.setProperty('--heat', String((c.avgVisits || 0) / cMax));
        cell.addEventListener('click', () => goTab('post', { month: c.month }));
        return cell;
      })));

    // --- 来訪 ---
    const yoyByMonth = new Map(ins.yoy.monthly.map((m) => [m.month, m.prevVisits]));
    const monthly = columnChart('来訪の推移（月別）',
      d.monthly.map((m) => {
        const prev = yoyByMonth.get(m.month) || 0;
        return {
          label: shortYm(m.month), value: m.visits, prev,
          tip: `${ymLabel(m.month)}：来訪 ${m.visits}回（前年 ${prev}回）・来訪者 ${m.visitors}人`,
          row: [ymLabel(m.month), m.visits, prev, prev ? `${Math.round(((m.visits - prev) / prev) * 100)}%` : '―'],
        };
      }), '回', ['月', '来訪数（回）', '前年同月（回）', '増減'], ['前年同月', '期間内']);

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

    // ヒートマップ（曜日 × 時間帯）
    const HOURS = Array.from({ length: 24 }, (_, i) => i);
    const hMax = Math.max(1, ...ins.heatmap.flat());
    const heat = h('section', { class: 'chart' },
      h('h3', {}, '曜日 × 時間帯の来訪'),
      h('p', { class: 'small muted' }, '色が濃いほど来訪が多い時間帯です。イベントの開催日時を決める参考に。'),
      h('div', { class: 'heat', role: 'img', 'aria-label': '曜日と時間帯ごとの来訪数' },
        h('div', { class: 'heat-row heat-head' }, h('span', {}), HOURS.map((x) => h('span', { class: 'heat-h' }, x % 3 === 0 ? String(x) : ''))),
        ins.heatmap.map((row, wd) => h('div', { class: 'heat-row' }, h('span', { class: 'heat-wd' }, WEEKDAYS[wd]),
          row.map((v, hr) => {
            const c = h('span', { class: 'heat-cell', title: `${WEEKDAYS[wd]}曜 ${hr}時台：${v}回`, tabindex: 0, 'data-tip': `${WEEKDAYS[wd]}曜 ${hr}時台：${v}回` });
            c.style.setProperty('--heat', String(v / hMax));
            return c;
          })))),
      dataTable(['曜日', ...HOURS.map((x) => `${x}時`)], ins.heatmap.map((row, wd) => [WEEKDAYS[wd], ...row])));

    // --- 来訪者 ---
    const attrs = [shareBars('性別', d.attributes.gender), shareBars('年代', d.attributes.ageGroup), shareBars('居住地域', d.attributes.region)];

    // --- 回遊・連携 ---
    const co = h('section', { class: 'chart' },
      h('h3', {}, '一緒に訪れているスポット（同じ月）'),
      h('p', { class: 'small muted' }, `期間内の来訪者 ${ins.coVisits.visitors}人のうち、同じ月に他のスポットへも訪れた人の割合。連携企画の相手の候補です。`),
      ins.coVisits.spots.length ? rateBars(ins.coVisits.spots.map((x) => ({ label: x.name, rate: x.rate, note: `${x.people}人` }))) : emptyNote('データがありません'));
    const routes = h('section', { class: 'chart' },
      h('h3', {}, '自店を含む回遊ルートの制覇'),
      d.routes.length ? h('ul', { class: 'list compact' }, d.routes.map((r) => h('li', {},
        h('strong', {}, r.name), h('div', { class: 'small muted' }, `制覇 ${r.completions}回・${r.people}人`)))) : emptyNote('自店を含むルートはありません'));

    // --- 地域との比較・特典 ---
    const cmpRow = (label, a, b) => {
      const diff = Math.round((a - b) * 10) / 10;
      const fa = h('div', { class: 'cmp-fill cmp-biz' }); fa.style.width = `${Math.min(100, a)}%`;
      const fb = h('div', { class: 'cmp-fill cmp-region' }); fb.style.width = `${Math.min(100, b)}%`;
      return h('li', {},
        h('div', { class: 'hbar-head' }, h('span', {}, label), h('span', { class: `cmp-diff ${diff >= 0 ? 'up' : 'down'}` }, `${diff >= 0 ? '▲' : '▼'} ${Math.abs(diff)}pt`)),
        h('div', { class: 'cmp-line' }, h('span', { class: 'cmp-who' }, '自店'), h('div', { class: 'hbar-track' }, fa), h('span', { class: 'cmp-v' }, `${a}%`)),
        h('div', { class: 'cmp-line' }, h('span', { class: 'cmp-who' }, '地域'), h('div', { class: 'hbar-track' }, fb), h('span', { class: 'cmp-v' }, `${b}%`)));
    };
    const R = ins.regional;
    const regional = h('section', { class: 'chart' },
      h('h3', {}, '地域全体との比較'),
      h('ul', { class: 'cmp' },
        cmpRow('再訪率', R.biz.repeatRate, R.region.repeatRate),
        cmpRow('誘致率', R.biz.attractionRate, R.region.attractionRate),
        cmpRow('特典の使用率', R.biz.rewardUseRate, R.region.rewardUseRate)),
      h('p', { class: 'small muted' }, '地域＝全事業者の平均（同じ定義で計算）'));
    const rewards = h('section', { class: 'chart' },
      h('h3', {}, '特典（自店の再訪ボーナス）'),
      h('div', { class: 'stats' },
        statTile('発行数', `${d.rewards.issued}件`), statTile('使用数', `${d.rewards.used}件`), statTile('使用率', `${d.rewards.useRate}%`)));
    const legacy = columnChart('参考：地域全体の特典獲得（既存アプリ）',
      d.legacyRewards.map((m) => ({ label: shortYm(m.month), tipLabel: ymLabel(m.month), value: m.count, tip: `${ymLabel(m.month)}：${m.count}件` })), '件',
      ['月', '件数（件）']);

    // --- 利用者の声（F-17：ひとこと・フォロー・四季） ---
    const V = d.voice;
    const voice = [
      wide(h('section', { class: 'chart' }, h('div', { class: 'stats' },
        statTile('フォロー中の人', `${V.followers}人`, '新着イベントを待っている人'),
        statTile('また来たい度', V.feedback.average === null ? '―' : `★ ${V.feedback.average}`, `ひとこと ${V.feedback.count}件（期間内）`),
        statTile('四季コンプリート', `${V.seasonComplete}人`, '自店の四季すべてに来た人')))),
      V.feedback.count ? shareBars('また来たい度の分布', [5, 4, 3, 2, 1].map((n) => ({ label: '★'.repeat(n), count: V.feedback.distribution[n - 1] })), '件') : null,
      h('section', { class: 'chart' }, h('h3', {}, '最近のひとこと'),
        V.feedback.recent.length ? h('ul', { class: 'list compact' }, V.feedback.recent.map((f) => h('li', {},
          h('span', { class: 'stars-view', 'aria-label': `また来たい度 ${f.rating}` }, '★'.repeat(f.rating) + '☆'.repeat(5 - f.rating)), ' ',
          h('span', {}, f.comment), h('span', { class: 'small muted' }, ` ${f.date}`)))) : emptyNote('まだひとことはありません'),
        h('p', { class: 'small muted' }, '名前などは表示しません。')),
    ];

    // --- 区分の切り替え（広い画面は左のタブ、狭い画面は上の横並び）。1 区分ずつ表示する ---
    // --- 概要：各区分の要点だけを 1 画面に。詳しくは各区分へ ---
    const more = (id, label) => h('button', { type: 'button', class: 'btn btn-ghost btn-small dash-more', onclick: () => show(id, true) }, `${label} ›`);
    const overview = [
      wide(h('section', { class: 'chart' }, h('h3', {}, 'いま注目の提案'),
        ins.cards.length ? h('div', { class: 'insight-cards' }, ins.cards.slice(0, 2).map(insightCard)) : emptyNote('いまは特に気になる点はありません'),
        ins.cards.length ? more('next', `提案をすべて見る（${ins.cards.length}件）`) : null)),
      h('section', { class: 'chart' }, h('h3', {}, '今月・来月の来訪見込み'),
        h('div', { class: 'stats' }, ins.forecast.slice(0, 2).map((f) => (f.items.length
          ? statTile(ymLabel(f.month), `約${f.expected}人`, `「次やりたい」に保存中 ${f.saving}人`)
          : statTile(ymLabel(f.month), '―', '自店のイベントなし')))),
        more('ahead', '見込みを詳しく見る')),
      h('section', { class: 'chart' }, h('h3', {}, '地域全体との比較'),
        h('ul', { class: 'cmp' }, cmpRow('再訪率', R.biz.repeatRate, R.region.repeatRate), cmpRow('誘致率', R.biz.attractionRate, R.region.attractionRate)),
        more('compare', '比較を詳しく見る')),
    ];

    // [id, アイコン, タブ名, 見出し, 説明, 中身（グラフはカードにして並べる）, 件数バッジ, 並べ方の指定]
    const SECTIONS = [
      ['overview', '🏠', '概要', '概要', '各区分の要点です。詳しくは左（上）のタブから見られます。', overview],
      ['next', '💡', '次の一手', '気づきと次の一手', '分析から、決まりごとに沿って自動で提案しています。', cards, ins.cards.length],
      ['ahead', '📅', '見込み', 'これからの見込み', null, [wide(forecast), near, dormant]],
      ['attract', '🎯', '誘致', '誘致', null, [wide(funnel), events, categories, wide(calendar)]],
      ['visits', '📊', '来訪', '来訪', null, [wide(monthly), mix, stages, wide(heat)]],
      ['people', '👥', '来訪者', '来訪者の属性', '3人未満の区分は「その他」にまとめています。', attrs, 0, 'cols3'],
      ['voice', '💬', '声', '利用者の声', null, voice],
      ['tour', '🧭', '回遊・連携', '回遊・連携', null, [co, routes]],
      ['compare', '🏅', '比較・特典', '地域との比較・特典', null, [regional, rewards, wide(legacy)]],
    ];
    let cur = SECTIONS.some((x) => x[0] === store.get('biz:dash')) ? store.get('biz:dash') : 'overview';
    const navBtns = new Map();
    const panels = new Map();
    const layout = h('div', { class: 'dash-layout' });
    const show = (id, byUser) => {
      cur = id;
      store.set('biz:dash', id);
      for (const [k, b] of navBtns) { b.classList.toggle('active', k === id); b.setAttribute('aria-selected', String(k === id)); }
      for (const [k, p] of panels) p.hidden = k !== id;
      if (byUser) {
        navBtns.get(id).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (layout.getBoundingClientRect().top < 0) layout.scrollIntoView({ block: 'start' });
      }
    };
    const nav = h('nav', { class: 'dash-nav', role: 'tablist', 'aria-label': 'ダッシュボードの区分' }, SECTIONS.map(([id, icon, label, , , , count]) => {
      const b = h('button', { type: 'button', role: 'tab', id: `dash-tab-${id}`, 'aria-controls': `dash-${id}`, onclick: () => show(id, true) },
        h('span', { class: 'dash-nav-icon', 'aria-hidden': 'true' }, icon), h('span', { class: 'dash-nav-label' }, label),
        count ? h('span', { class: 'dash-nav-count', 'aria-label': `${count}件` }, String(count)) : null);
      navBtns.set(id, b);
      return b;
    }));
    const main = h('div', { class: 'dash-main' }, SECTIONS.map(([id, icon, , title, intro, kids, , gridClass]) => {
      const content = Array.isArray(kids)
        ? h('div', { class: `dash-grid${gridClass ? ` ${gridClass}` : ''}` }, kids.filter(Boolean).map((k) => { k.classList.add('card'); return k; }))
        : kids;
      const p = h('section', { class: 'dash-panel', id: `dash-${id}`, role: 'tabpanel', 'aria-labelledby': `dash-tab-${id}` },
        h('h2', {}, `${icon} ${title}`), intro ? h('p', { class: 'small muted' }, intro) : null, content);
      panels.set(id, p);
      return p;
    }));
    layout.append(nav, main);
    show(cur, false);

    body.replaceChildren(
      h('section', { class: 'card dash-summary' },
        h('div', { class: 'dash-summary-head' },
          h('div', {}, h('h2', {}, 'ダッシュボード'),
            h('p', { class: 'small muted' }, `${ymLabel(d.period.from)}〜${ymLabel(d.period.to)}の実績です。数字は集計値のみで、個人は分かりません。`)),
          pForm),
        summary),
      layout);
  }

  // ======== QR コード ========
  async function renderQr() {
    const spots = await api('GET', `/api/biz/${bid}/spots`);
    const qrs = h('div', { class: 'qr-list print-area' }, spots.map((s) => h('div', { class: 'qr-card' },
      qrImage(s.code),
      h('div', { class: 'qr-spot' }, s.name),
      h('div', { class: 'qr-code-text' }, `コード：${s.code}`),
      h('div', { class: 'small' }, 'アプリ「またたび」で読み取ってスタンプを集めよう'))));
    body.replaceChildren(h('section', { class: 'card' },
      h('h2', {}, '店頭掲示用 QR コード'),
      h('p', { class: 'small muted' }, '印刷して店頭に掲示すると、来訪者がスタンプを獲得できます。'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => window.print() }, '🖨 QR コードを印刷'),
      qrs));
  }

  drawTabs();
  view.replaceChildren(
    h('div', { class: 'notice' }, 'デモ機能：事業者画面は、事業者ごとの 6 桁のコードで操作します（本番では事業者のログインが必要です）'),
    h('h1', { class: 'page-title' }, '事業者画面'),
    h('div', { class: 'biz-head' }, h('label', { class: 'field' }, '事業者', sel), tabBar),
    body,
    h('p', { class: 'center small' }, h('a', { href: '#/home' }, '利用者画面へ戻る')));
  await load();
}
