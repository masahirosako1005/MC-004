// 事業者画面（認証なしのデモ機能）：発信と実績／ダッシュボード（分析と次の一手）／店頭掲示用 QR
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
const shortYm = (ym) => String(Number(ym.split('-')[1]));
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '―');

// ---------------- グラフ部品（1 系列。値は表でも見られる） ----------------
function statTile(label, value, note) {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), note ? h('div', { class: 'stat-note' }, note) : null);
}

function dataTable(head, rows) {
  return h('details', { class: 'data-table' },
    h('summary', {}, '表で見る'),
    h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', {}, c)))))))));
}

/** 縦棒グラフ：data = [{ label, value, tip, row }] */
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
    try {
      if (tab === 'post') await renderPost();
      else if (tab === 'dash') await renderDash();
      else await renderQr();
    } catch (e) {
      body.replaceChildren(h('div', { class: 'card error' }, e.message));
    }
  }

  // ======== 発信と実績・お知らせ ========
  async function renderPost() {
    const [spots, items, notices] = await Promise.all([
      api('GET', `/api/biz/${bid}/spots`), api('GET', `/api/biz/${bid}/items`), api('GET', `/api/biz/${bid}/notices`),
    ]);
    const pf = prefill;
    prefill = null;

    // --- 発信フォーム ---
    const spotSel = h('select', { required: true }, spots.map((s) => h('option', { value: s.id }, s.name)));
    const monthSel = h('select', {}, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: pf && pf.month === i + 1 }, `${i + 1}月`)));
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

    // --- 保存した人へのお知らせ（F-15） ---
    const nItem = h('select', { 'aria-label': 'お知らせするイベント' }, items.map((i) => h('option', { value: i.id, selected: pf && pf.noticeItemId === i.id }, `${i.month}月 ${i.title}（保存 ${i.saves}人）`)));
    const nMsg = h('textarea', { maxlength: 100, rows: 2, placeholder: '例：今年は開催日を 1 週間延長します！ご来場お待ちしています' });
    const nErr = h('p', { class: 'form-error', role: 'alert' });
    const nForm = h('form', { class: 'form', novalidate: true },
      h('label', { class: 'field' }, 'イベント', nItem),
      h('label', { class: 'field' }, 'お知らせ（100文字まで）', nMsg),
      nErr,
      h('button', { type: 'submit', class: 'btn btn-accent btn-block' }, '保存した人にお知らせする'));
    nForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      nErr.textContent = '';
      if (!nMsg.value.trim()) { nErr.textContent = 'お知らせの内容を入力してください'; return; }
      try {
        const r = await api('POST', `/api/biz/${bid}/notices`, { itemId: Number(nItem.value), message: nMsg.value });
        toast(`お知らせを送りました（${r.recipients}人に届きます）`, 'success');
        load();
      } catch (e) { nErr.textContent = e.message; }
    });
    const noticeList = notices.length ? h('ul', { class: 'list compact' }, notices.map((n) => h('li', {},
      h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${n.month}月`), h('span', { class: 'small muted' }, new Date(n.createdAt).toLocaleDateString('ja-JP'))),
      h('strong', {}, n.title), h('div', {}, n.message),
      h('div', { class: 'small muted' }, `届く人数：${n.recipients}人（保存中の人）`)))) : emptyNote('まだお知らせを送っていません');

    // --- 発信中のイベントと実績 ---
    const list = items.length ? h('ul', { class: 'list' }, items.map((i) => {
      const del = h('button', { type: 'button', class: 'btn btn-small btn-link' }, '削除');
      del.addEventListener('click', async () => {
        if (!confirm(`「${i.title}」を削除しますか？`)) return;
        try { await api('DELETE', `/api/biz/${bid}/items/${i.id}`); toast('削除しました'); load(); } catch (e) { toast(e.message, 'error'); }
      });
      const notify = h('button', { type: 'button', class: 'btn btn-small btn-ghost' }, 'お知らせする');
      notify.addEventListener('click', () => { nItem.value = String(i.id); noticeCard.scrollIntoView({ behavior: 'smooth' }); nMsg.focus(); });
      return h('li', {},
        h('div', { class: 'item-head' }, h('span', { class: 'badge' }, `${i.month}月`), i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null),
        h('strong', {}, i.title), h('div', { class: 'small muted' }, i.spotName),
        i.description ? h('div', { class: 'small' }, i.description) : null,
        h('div', { class: 'kpis' },
          h('span', { class: 'kpi', title: '「次やりたい」に保存した人数（かなえた人を含む）' }, '保存 ', h('b', {}, i.saves), '人'),
          h('span', { class: 'kpi', title: 'このスポットに、イベントの月に来訪した数' }, '訪問 ', h('b', {}, i.visits), '回'),
          h('span', { class: 'kpi kpi-main', title: '訪問のうち、このイベントを保存していた人の人数' }, '誘致 ', h('b', {}, i.attracted), '人')),
        h('div', { class: 'row-actions' }, notify, del));
    })) : emptyNote('まだ発信していません');

    const postCard = h('section', { class: 'card' }, h('h2', {}, '季節のイベントを発信する'),
      pf && pf.month ? h('p', { class: 'notice' }, `「次の一手」から開きました：${pf.month}月のイベントを発信しましょう`) : null, form);
    const noticeCard = h('section', { class: 'card', id: 'notice-card' },
      h('h2', {}, '保存した人へのお知らせ'),
      h('p', { class: 'small muted' }, 'イベントを「次やりたい」に保存している人のホームに表示されます（90日間）。開催日や見どころを伝えて、来訪を後押ししましょう。'),
      nForm, h('h3', {}, '送ったお知らせ'), noticeList);
    body.replaceChildren(
      postCard,
      noticeCard,
      h('section', { class: 'card' },
        h('h2', {}, '発信中の季節のイベント'),
        h('p', { class: 'small muted' }, '保存＝「次やりたい」に保存した人数／訪問＝イベントの月にスポットへ来訪した数／誘致＝訪問のうち保存していた人の人数（全期間）'),
        list));
    if (pf && pf.noticeItemId) { noticeCard.scrollIntoView(); nMsg.focus(); } else if (pf && pf.month) { postCard.scrollIntoView(); title.focus(); }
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
    const yoyText = ins.yoy.changeRate === null ? '前年データなし' : `前年同期比 ${ins.yoy.changeRate > 0 ? '+' : ''}${ins.yoy.changeRate}%`;
    const summary = h('div', { class: 'stats' },
      statTile('来訪数', `${s.visits}回`, yoyText),
      statTile('来訪者数', `${s.visitors}人`),
      statTile('新規来訪者', `${s.newVisitors}人`, '初めての来訪が期間内'),
      statTile('再訪率', `${s.repeatRate}%`, `地域平均 ${ins.regional.region.repeatRate}%`));

    // --- 気づきと次の一手 ---
    const cards = ins.cards.length ? h('div', { class: 'insight-cards' }, ins.cards.map((c) => {
      const act = c.action ? h('button', { type: 'button', class: 'btn btn-small btn-accent' }, c.action.label) : null;
      if (act) {
        act.addEventListener('click', () => {
          if (c.action.type === 'notice') goTab('post', { noticeItemId: c.action.itemId });
          else goTab('post', { month: c.action.month || null });
        });
      }
      return h('article', { class: `insight insight-${c.level}` },
        h('div', { class: 'insight-icon', 'aria-hidden': 'true' }, c.icon),
        h('div', {}, h('h3', {}, c.title), h('p', {}, c.body), act));
    })) : emptyNote('いまは特に気になる点はありません');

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
          label: shortYm(m.month), value: m.visits,
          tip: `${ymLabel(m.month)}：来訪 ${m.visits}回（前年 ${prev}回）・来訪者 ${m.visitors}人`,
          row: [ymLabel(m.month), m.visits, prev, prev ? `${Math.round(((m.visits - prev) / prev) * 100)}%` : '―'],
        };
      }), '回', ['月', '来訪数（回）', '前年同月（回）', '増減']);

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
    const attrs = h('div', {},
      h('p', { class: 'small muted' }, '3人未満の区分は「その他」にまとめています。'),
      shareBars('性別', d.attributes.gender), shareBars('年代', d.attributes.ageGroup), shareBars('居住地域', d.attributes.region));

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

    // --- 目次 ---
    const SECTIONS = [
      ['next', '次の一手'], ['ahead', '見込み'], ['attract', '誘致'], ['visits', '来訪'], ['people', '来訪者'], ['tour', '回遊・連携'], ['compare', '比較・特典'],
    ];
    const toc = h('nav', { class: 'toc', 'aria-label': 'ダッシュボードの目次' }, SECTIONS.map(([id, label]) => h('button', {
      type: 'button', class: 'chip', onclick: () => document.getElementById(`dash-${id}`)?.scrollIntoView({ behavior: 'smooth' }),
    }, label)));
    const sec = (id, title, ...kids) => h('section', { class: 'card', id: `dash-${id}` }, h('h2', {}, title), ...kids);

    body.replaceChildren(
      h('section', { class: 'card' },
        h('h2', {}, 'ダッシュボード'),
        h('p', { class: 'small muted' }, `${ymLabel(d.period.from)}〜${ymLabel(d.period.to)}の実績です。数字は集計値のみで、個人は分かりません。`),
        pForm, summary),
      toc,
      sec('next', '💡 気づきと次の一手', h('p', { class: 'small muted' }, '分析から、決まりごとに沿って自動で提案しています。'), cards),
      sec('ahead', '📅 これからの見込み', forecast, near, dormant),
      sec('attract', '🎯 誘致', funnel, events, calendar),
      sec('visits', '📊 来訪', monthly, mix, stages, heat),
      sec('people', '👥 来訪者の属性', attrs),
      sec('tour', '🧭 回遊・連携', co, routes),
      sec('compare', '🏅 地域との比較・特典', regional, rewards, legacy));
  }

  // ======== QR コード ========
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
