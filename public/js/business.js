// 事業者画面（認証なしのデモ機能）：季節の楽しみの発信と、スポットの QR 表示
import qrcode from '../vendor/qrcode.mjs';
import { h, api, toast, store, emptyNote } from './util.js';
import { QR_PREFIX } from './qr.js';

function qrImage(code) {
  const qr = qrcode(0, 'M');
  qr.addData(QR_PREFIX + code);
  qr.make();
  return h('img', { src: qr.createDataURL(6, 2), alt: `QRコード ${code}`, class: 'qr-img', width: 180, height: 180 });
}

export async function renderBusiness(view) {
  const businesses = await api('GET', '/api/biz/businesses');
  if (!businesses.length) { view.replaceChildren(emptyNote('事業者が登録されていません')); return; }
  let bid = Number(store.get('biz:selected')) || businesses[0].id;
  if (!businesses.some((b) => b.id === bid)) bid = businesses[0].id;

  const sel = h('select', { 'aria-label': '事業者を選ぶ' }, businesses.map((b) => h('option', { value: b.id, selected: b.id === bid }, b.name)));
  const body = h('div', {});
  sel.addEventListener('change', () => { bid = Number(sel.value); store.set('biz:selected', String(bid)); load(); });

  async function load() {
    const [spots, items] = await Promise.all([api('GET', `/api/biz/${bid}/spots`), api('GET', `/api/biz/${bid}/items`)]);

    // 登録フォーム
    const spotSel = h('select', { required: true }, spots.map((s) => h('option', { value: s.id }, s.name)));
    const monthSel = h('select', {}, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1 }, `${i + 1}月`)));
    const title = h('input', { type: 'text', maxlength: 50, required: true, placeholder: '例：秋限定 栗のパフェ' });
    const desc = h('textarea', { maxlength: 300, rows: 3, placeholder: '楽しみの説明（300文字まで）' });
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
        toast('季節の楽しみを発信しました', 'success');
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
        h('div', { class: 'row-actions' }, del));
    })) : emptyNote('まだ発信していません');

    const qrs = h('div', { class: 'qr-list print-area' }, spots.map((s) => h('div', { class: 'qr-card' },
      qrImage(s.code),
      h('div', { class: 'qr-spot' }, s.name),
      h('div', { class: 'qr-code-text' }, `コード：${s.code}`),
      h('div', { class: 'small' }, '旅の続きパスポートで読み取ってスタンプを集めよう'))));

    body.replaceChildren(
      h('section', { class: 'card' }, h('h2', {}, '季節の楽しみを発信する'), form),
      h('section', { class: 'card' }, h('h2', {}, '発信中の季節の楽しみ'), list),
      h('section', { class: 'card' },
        h('h2', {}, '店頭掲示用 QR コード'),
        h('p', { class: 'small muted' }, '印刷して店頭に掲示すると、来訪者がスタンプを獲得できます。'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => window.print() }, '🖨 QR コードを印刷'),
        qrs));
  }

  view.replaceChildren(
    h('div', { class: 'notice' }, 'デモ機能：事業者画面は認証なしで使えます（本番では事業者のログインが必要です）'),
    h('h1', { class: 'page-title' }, '事業者画面'),
    h('label', { class: 'field' }, '事業者', sel),
    body,
    h('p', { class: 'center small' }, h('a', { href: '#/home' }, '利用者画面へ戻る')));
  await load();
}
