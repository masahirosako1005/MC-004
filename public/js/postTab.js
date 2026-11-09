// 事業者画面「発信」タブ（要件 F-16）：発信フォーム（新規・編集）、アドバイス、チェックリスト、プレビュー、
// 連携の依頼、保存した人などへのお知らせ、発信一覧（状態・月で絞り込み）
import { h, api, toast, emptyNote } from './util.js';
import { eventCard, whenText, statusBadge, CATEGORY_ICONS } from './eventCard.js';

const CATEGORIES = ['食', '体験', '景色', '買い物', '文化', 'その他'];
const TARGETS = [
  ['savers', '保存した人'], ['followers', 'フォロー中の人'], ['dormant', 'しばらく来ていない常連'], ['near', 'あと1回で段階が上がる人'],
];
const IMAGE_MAX = 1024 * 1024;

// ---- 開催状態（サーバーの eventStatus と同じ考え方。プレビュー用） ----
function todayStr() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function previewStatus(i) {
  const d = todayStr();
  if (i.startDate) {
    const end = i.endDate || i.startDate;
    if (d >= i.startDate && d <= end) return { key: 'ongoing', label: '開催中' };
    if (d < i.startDate) {
      const days = Math.round((Date.parse(i.startDate) - Date.parse(d)) / 864e5);
      return days <= 92 ? { key: 'upcoming', label: `あと${days}日で開始` } : { key: 'off', label: '季節外' };
    }
    return { key: 'off', label: '季節外' };
  }
  const m = Number(d.slice(5, 7));
  if (i.month === m) return { key: 'ongoing', label: '今月開催' };
  const ahead = (i.month - m + 12) % 12;
  return ahead >= 1 && ahead <= 3 ? { key: 'upcoming', label: `${ahead}か月後` } : { key: 'off', label: '季節外' };
}

/** 写真を長辺 1200px の JPEG に縮小して data URL にする */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('写真は JPEG・PNG・WebP を選んでください');
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    const url = c.toDataURL('image/jpeg', q);
    if ((url.length - url.indexOf(',') - 1) * 0.75 <= IMAGE_MAX) return url;
  }
  throw new Error('写真が大きすぎます。別の写真を選んでください');
}

/** 発信前のチェックリスト（決まりごと。AI は使わない） */
function checklist(v) {
  const d = v.description || '';
  return [
    ['開催日時が入っている', !!v.startDate],
    ['説明が 50 文字以上ある', d.length >= 50],
    ['料金が書いてある（円・無料など）', /円|無料|料金|¥/.test(d)],
    ['所要時間や時間帯が書いてある', /分|時間|時〜|:\d\d/.test(d) || !!v.startTime],
    ['カテゴリを選んだ', !!v.category],
    ['写真がある', !!v.hasImage],
    ['イベント限定の特典がある', !!v.eventCoupon],
    ['早期予約の特典がある（保存→来訪を後押し）', !!v.earlyCoupon],
  ];
}

export async function renderPostTab(body, bid, prefill, load) {
  const [spots, items, notices, partnerSpots, requests, verify] = await Promise.all([
    api('GET', `/api/biz/${bid}/spots`), api('GET', `/api/biz/${bid}/items`), api('GET', `/api/biz/${bid}/notices`),
    api('GET', `/api/biz/${bid}/partner-spots`), api('GET', `/api/biz/${bid}/partner-requests`), api('GET', `/api/biz/${bid}/verify`),
  ]);
  const pf = prefill || {};
  let editing = null; // 編集中のイベント
  let pickedImage = null; // 選んだ写真（data URL）
  let removeImage = false;

  // ================= 発信フォーム =================
  const f = {
    spot: h('select', { required: true }, spots.map((s) => h('option', { value: s.id }, s.name))),
    month: h('select', {}, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: pf.month === i + 1 }, `${i + 1}月`))),
    title: h('input', { type: 'text', maxlength: 50, required: true, placeholder: '例：秋限定 栗のパフェ' }),
    desc: h('textarea', { maxlength: 300, rows: 4, placeholder: '内容・料金・所要時間など（300文字まで）' }),
    category: h('select', {}, h('option', { value: '' }, '選んでください'), CATEGORIES.map((c) => h('option', { value: c }, `${CATEGORY_ICONS[c]} ${c}`))),
    startDate: h('input', { type: 'date' }),
    endDate: h('input', { type: 'date' }),
    startTime: h('input', { type: 'time' }),
    endTime: h('input', { type: 'time' }),
    limited: h('input', { type: 'checkbox' }),
    coupon: h('input', { type: 'text', maxlength: 50, placeholder: '例：期間中の来訪でドリンク1杯サービス' }),
    early: h('input', { type: 'text', maxlength: 50, placeholder: '例：保存して来訪したらデザート1品' }),
    partner: h('select', {}, h('option', { value: '' }, 'なし'), partnerSpots.map((s) => h('option', { value: s.id }, `${s.name}（${s.businessName}）`))),
    image: h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' }),
  };
  const formTitle = h('h2', {}, '季節のイベントを発信する');
  const submitBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, '発信する');
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-block', hidden: true }, '編集をやめる');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const imgNow = h('div', { class: 'img-now' });
  const monthNote = h('span', { class: 'small muted' });

  const values = () => ({
    spotId: Number(f.spot.value), month: Number(f.month.value), title: f.title.value, description: f.desc.value,
    category: f.category.value || null, startDate: f.startDate.value || null, endDate: f.endDate.value || null,
    startTime: f.startTime.value || null, endTime: f.endTime.value || null, isLimited: f.limited.checked,
    eventCoupon: f.coupon.value || null, earlyCoupon: f.early.value || null, partnerSpotId: f.partner.value ? Number(f.partner.value) : null,
  });

  // ---- アドバイス・チェックリスト・プレビュー ----
  const advice = h('div', { class: 'advice' });
  const checks = h('ul', { class: 'checks' });
  const preview = h('div', { class: 'preview' });
  let adviceMonth = 0;
  async function refreshAdvice() {
    const m = f.startDate.value ? Number(f.startDate.value.slice(5, 7)) : Number(f.month.value);
    if (m === adviceMonth) return;
    adviceMonth = m;
    try {
      const a = await api('GET', `/api/biz/${bid}/advice?month=${m}`);
      const rows = [
        ['📈', `${m}月の来訪：昨年 ${a.lastYear.visits}回（前々年 ${a.twoYearsAgo.visits}回）／月平均 ${a.monthlyAverage}回`],
        ['🗺', a.regionEvents.count ? `同じ月の地域のイベント ${a.regionEvents.count}件：${a.regionEvents.examples.join('、')}` : '同じ月の地域のイベントはまだありません（目立つチャンス）'],
        ['🎯', a.attractionRate === null ? `この月の自店のイベントはまだありません` : `この月の自店のイベントの誘致率 ${a.attractionRate}%・保存中 ${a.saving}人`],
        ['⏰', a.bestSlot ? `来訪が多いのは ${a.bestSlot.weekday}曜 ${a.bestSlot.from}〜${a.bestSlot.to}時` : '曜日・時間帯のデータはまだありません'],
      ];
      advice.replaceChildren(h('h3', {}, `💡 ${m}月に発信するときの参考`), h('ul', {}, rows.map(([i, t]) => h('li', {}, h('span', { 'aria-hidden': 'true' }, i), ' ', t))));
    } catch (e) { advice.replaceChildren(h('p', { class: 'small muted' }, e.message)); }
  }
  function refreshLive() {
    const v = values();
    if (v.startDate) {
      f.month.value = String(Number(v.startDate.slice(5, 7)));
      f.month.disabled = true;
      monthNote.textContent = '（開始日の月になります）';
    } else { f.month.disabled = false; monthNote.textContent = ''; }
    const hasImage = !!pickedImage || (!!(editing && editing.image) && !removeImage);
    const list = checklist({ ...v, hasImage });
    void list;
    const done = list.filter((x) => x[1]).length;
    checks.replaceChildren(h('li', { class: 'checks-head' }, `チェックリスト ${done}/${list.length}`),
      ...list.map(([label, ok]) => h('li', { class: ok ? 'ok' : '' }, ok ? '✓ ' : '・ ', label)));
    const spot = spots.find((s) => s.id === v.spotId);
    const p = partnerSpots.find((s) => s.id === v.partnerSpotId);
    const img = pickedImage || (editing && editing.image && !removeImage ? editing.image : null);
    const item = {
      ...v, month: v.startDate ? Number(v.startDate.slice(5, 7)) : v.month, title: v.title || '（タイトル）',
      spotName: spot ? spot.name : '', image: img, status: null,
      partner: p ? { spotId: p.id, spotName: `${p.name}（承認後に表示）` } : null,
    };
    item.status = previewStatus(item);
    preview.replaceChildren(h('h3', {}, '👀 利用者からの見え方'), eventCard(item, { footer: h('button', { type: 'button', class: 'btn btn-small btn-accent', disabled: true }, '☆ 次やりたい') }));
    refreshAdvice();
  }
  for (const el of Object.values(f)) {
    el.addEventListener('input', refreshLive);
    el.addEventListener('change', refreshLive);
  }
  f.image.addEventListener('change', async () => {
    const file = f.image.files[0];
    if (!file) { pickedImage = null; refreshLive(); return; }
    try { pickedImage = await shrinkImage(file); removeImage = false; } catch (e) { pickedImage = null; f.image.value = ''; toast(e.message, 'error'); }
    refreshLive();
  });

  function fill(i, { copy = false } = {}) {
    editing = copy ? null : i;
    pickedImage = null; removeImage = false; f.image.value = '';
    f.spot.value = String(i.spotId);
    f.month.value = String(i.month);
    f.title.value = copy ? `${i.title}` : i.title;
    f.desc.value = i.description || '';
    f.category.value = i.category || '';
    // 複製のときは開催日を 1 年後にずらす
    const shift = (d) => (d && copy ? `${Number(d.slice(0, 4)) + 1}${d.slice(4)}` : d || '');
    f.startDate.value = shift(i.startDate);
    f.endDate.value = shift(i.endDate);
    f.startTime.value = i.startTime || '';
    f.endTime.value = i.endTime || '';
    f.limited.checked = !!i.isLimited;
    f.coupon.value = i.eventCoupon || '';
    f.early.value = i.earlyCoupon || '';
    f.partner.value = i.partner ? String(i.partner.spotId) : '';
    formTitle.textContent = copy ? `「${i.title}」を複製して発信` : `「${i.title}」を編集`;
    submitBtn.textContent = copy ? '複製して発信する' : '更新する';
    cancelBtn.hidden = false;
    imgNow.replaceChildren(...(!copy && i.image ? [
      h('img', { src: i.image, alt: '', class: 'img-thumb' }),
      h('button', { type: 'button', class: 'btn btn-small btn-link', onclick: () => { removeImage = true; imgNow.replaceChildren(h('span', { class: 'small muted' }, '写真は更新時に削除されます')); refreshLive(); } }, '写真を削除'),
    ] : []));
    postCard.scrollIntoView({ behavior: 'smooth' });
    f.title.focus();
    refreshLive();
  }
  function resetForm() {
    editing = null; pickedImage = null; removeImage = false;
    form.reset();
    formTitle.textContent = '季節のイベントを発信する';
    submitBtn.textContent = '発信する';
    cancelBtn.hidden = true;
    imgNow.replaceChildren();
    refreshLive();
  }
  cancelBtn.addEventListener('click', resetForm);

  const form = h('form', { class: 'form', novalidate: true },
    h('label', { class: 'field' }, 'スポット', f.spot),
    h('label', { class: 'field' }, 'タイトル（50文字まで）', f.title),
    h('label', { class: 'field' }, 'カテゴリ', f.category),
    h('fieldset', { class: 'fieldset' }, h('legend', {}, '開催日時（任意）'),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, '開始日', f.startDate), h('label', { class: 'field' }, '終了日', f.endDate)),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, '開始時刻', f.startTime), h('label', { class: 'field' }, '終了時刻', f.endTime)),
      h('label', { class: 'field' }, h('span', {}, '月 ', monthNote), f.month)),
    h('label', { class: 'field' }, '説明', f.desc),
    h('label', { class: 'field' }, '写真（任意・JPEG／PNG／WebP）', f.image), imgNow,
    h('label', { class: 'field' }, 'イベント限定の特典（任意・50文字まで）', f.coupon),
    h('label', { class: 'field' }, '早期予約の特典（任意・50文字まで）：「次やりたい」に保存してから来訪した人に', f.early),
    h('label', { class: 'field' }, '連携先（任意・相手の承認後に表示）', f.partner),
    h('label', { class: 'check' }, f.limited, ' 季節限定として表示する'),
    err, submitBtn, cancelBtn);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    if (!f.title.value.trim()) { err.textContent = 'タイトルを入力してください'; return; }
    submitBtn.disabled = true;
    try {
      let id;
      if (editing) {
        await api('PUT', `/api/biz/${bid}/items/${editing.id}`, values());
        id = editing.id;
        if (removeImage && !pickedImage) await api('DELETE', `/api/biz/${bid}/items/${id}/image`);
      } else {
        id = (await api('POST', `/api/biz/${bid}/items`, values())).id;
      }
      if (pickedImage) await api('POST', `/api/biz/${bid}/items/${id}/image`, { data: pickedImage });
      toast(editing ? 'イベントを更新しました' : '季節のイベントを発信しました', 'success');
      load();
    } catch (e) {
      err.textContent = e.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  const postCard = h('section', { class: 'card', id: 'post-card' },
    formTitle,
    pf.month ? h('p', { class: 'notice' }, `「次の一手」から開きました：${pf.month}月のイベントを発信しましょう`) : null,
    h('div', { class: 'post-layout' }, form, h('aside', { class: 'post-side' }, advice, checks, preview)));

  // ================= 連携の依頼 =================
  const pending = requests.filter((r) => r.partnerStatus === 'pending');
  const approved = requests.filter((r) => r.partnerStatus === 'approved');
  const answer = async (r, approve) => {
    try {
      await api('POST', `/api/biz/${bid}/partner-requests/${r.id}`, { approve });
      toast(approve ? '連携を承認しました' : '連携を辞退しました', 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
  };
  const partnerCard = requests.length ? h('section', { class: 'card' },
    h('h2', {}, '🤝 連携イベント'),
    pending.length ? h('div', {}, h('h3', {}, `承認待ちの依頼（${pending.length}）`), h('ul', { class: 'list' }, pending.map((r) => h('li', {},
      h('strong', {}, r.title), h('div', { class: 'small muted' }, `${r.ownerName}（${r.spotName}）から、${r.partnerSpotName}を連携先にした依頼・${whenText(r)}`),
      r.description ? h('div', { class: 'small' }, r.description) : null,
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => answer(r, true) }, '承認する'),
        h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => answer(r, false) }, '辞退する')))))) : null,
    approved.length ? h('div', {}, h('h3', {}, '参加している連携イベント'), h('ul', { class: 'list compact' }, approved.map((r) => h('li', {},
      h('strong', {}, r.title), h('div', { class: 'small muted' }, `主催：${r.ownerName}・${whenText(r)}`))))) : null) : null;

  // ================= お知らせ =================
  const nTarget = h('div', { class: 'radio-row', role: 'radiogroup', 'aria-label': 'お知らせの対象' });
  let target = pf.noticeTarget || 'savers';
  const nItem = h('select', { 'aria-label': 'イベント' }, h('option', { value: '' }, 'イベントを選ばない'),
    items.map((i) => h('option', { value: i.id, selected: pf.noticeItemId === i.id }, `${i.month}月 ${i.title}（保存 ${i.saves}人）`)));
  const nMsg = h('textarea', { maxlength: 100, rows: 2, placeholder: '例：今年は開催日を 1 週間延長します！ご来場お待ちしています' });
  const nWhen = h('select', { 'aria-label': '送るタイミング' },
    h('option', { value: 'now' }, '今すぐ送る'), h('option', { value: 'premonth' }, '開催の前月 1 日に自動で送る'), h('option', { value: 'at' }, '日時を指定する'));
  const nAt = h('input', { type: 'datetime-local', hidden: true, 'aria-label': '送信日時' });
  const nCount = h('p', { class: 'small', role: 'status' });
  const nErr = h('p', { class: 'form-error', role: 'alert' });
  async function refreshTargets() {
    nTarget.replaceChildren(...TARGETS.map(([k, label]) => h('label', { class: `radio ${k === target ? 'on' : ''}` },
      h('input', { type: 'radio', name: 'ntarget', value: k, checked: k === target, onchange: () => { target = k; refreshTargets(); } }), ` ${label}`)));
    nItem.options[0].textContent = target === 'savers' ? 'イベントを選んでください' : 'イベントを選ばない';
    const premonth = nWhen.querySelector('option[value="premonth"]');
    premonth.disabled = !nItem.value;
    if (premonth.disabled && nWhen.value === 'premonth') nWhen.value = 'now';
    nAt.hidden = nWhen.value !== 'at';
    try {
      const c = await api('GET', `/api/biz/${bid}/notice-targets${nItem.value ? `?itemId=${nItem.value}` : ''}`);
      const n = target === 'savers' ? c.savers : c[target];
      nCount.textContent = n === null || n === undefined ? 'イベントを選ぶと、届く人数が表示されます' : `届く人数：${n}人（個人は分かりません）`;
    } catch (e) { nCount.textContent = e.message; }
  }
  nItem.addEventListener('change', refreshTargets);
  nWhen.addEventListener('change', refreshTargets);
  const nForm = h('form', { class: 'form', novalidate: true },
    h('div', { class: 'field' }, '対象', nTarget),
    h('label', { class: 'field' }, 'イベント', nItem),
    h('label', { class: 'field' }, 'お知らせ（100文字まで）', nMsg),
    h('label', { class: 'field' }, '送るタイミング', nWhen), nAt,
    nCount, nErr,
    h('button', { type: 'submit', class: 'btn btn-accent btn-block' }, 'お知らせを登録する'));
  nForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    nErr.textContent = '';
    if (!nMsg.value.trim()) { nErr.textContent = 'お知らせの内容を入力してください'; return; }
    if (target === 'savers' && !nItem.value) { nErr.textContent = '保存した人に送るときは、イベントを選んでください'; return; }
    if (nWhen.value === 'at' && !nAt.value) { nErr.textContent = '送信日時を入れてください'; return; }
    try {
      const r = await api('POST', `/api/biz/${bid}/notices`, {
        target, itemId: nItem.value ? Number(nItem.value) : null, message: nMsg.value, schedule: nWhen.value, sendAt: nAt.value || undefined,
      });
      const when = r.scheduled ? `${new Date(r.sendAt).toLocaleString('ja-JP')} に送信予定` : '送信しました';
      toast(`お知らせを${when}（${r.recipients}人）`, 'success');
      load();
    } catch (e) { nErr.textContent = e.message; }
  });
  const noticeList = notices.length ? h('ul', { class: 'list compact' }, notices.map((n) => {
    const cancel = n.scheduled ? h('button', { type: 'button', class: 'btn btn-small btn-link' }, '取り消す') : null;
    if (cancel) {
      cancel.addEventListener('click', async () => {
        if (!confirm('予約中のお知らせを取り消しますか？')) return;
        try { await api('DELETE', `/api/biz/${bid}/notices/${n.id}`); toast('取り消しました'); load(); } catch (e) { toast(e.message, 'error'); }
      });
    }
    return h('li', {},
      h('div', { class: 'item-head' },
        h('span', { class: `badge ${n.scheduled ? 'badge-status-upcoming' : 'badge-done'}` }, n.scheduled ? '予約中' : '送信済み'),
        h('span', { class: 'badge' }, n.targetLabel),
        h('span', { class: 'small muted' }, new Date(n.sendAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }))),
      n.title ? h('strong', {}, `${n.month}月 ${n.title}`) : null,
      h('div', {}, n.message),
      h('div', { class: 'small muted' }, `届く人数：${n.recipients}人`,
        n.visitedAfter !== null && n.visitedAfter !== undefined ? h('span', { class: 'kpi kpi-main effect' }, '送信後に来訪 ', h('b', {}, n.visitedAfter), '人') : null, cancel));
  })) : emptyNote('まだお知らせを送っていません');
  const noticeCard = h('section', { class: 'card', id: 'notice-card' },
    h('h2', {}, '📣 お知らせ'),
    h('p', { class: 'small muted' }, '対象の人のホームに表示されます（90日間）。開催日や見どころを伝えて、来訪を後押ししましょう。'),
    nForm, h('h3', {}, '登録したお知らせ'), noticeList);

  // ================= 発信一覧（状態・月で絞り込み） =================
  let fState = 'all';
  let fMonth = 0;
  const listWrap = h('div', {});
  const filterBar = h('div', { class: 'month-chips' });
  const fMonthSel = h('select', { 'aria-label': '月で絞り込む', class: 'select-small' }, h('option', { value: 0 }, 'すべての月'),
    Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1 }, `${i + 1}月`)));
  fMonthSel.addEventListener('change', () => { fMonth = Number(fMonthSel.value); drawList(); });
  function drawList() {
    const count = (k) => items.filter((i) => k === 'all' || i.status.key === k).length;
    filterBar.replaceChildren(...[['all', 'すべて'], ['ongoing', '開催中'], ['upcoming', '近日'], ['off', '季節外']].map(([k, label]) => h('button', {
      type: 'button', class: `chip chip-small ${k === fState ? 'active' : ''}`, onclick: () => { fState = k; drawList(); },
    }, `${label} ${count(k)}`)));
    const shown = items.filter((i) => (fState === 'all' || i.status.key === fState) && (!fMonth || i.month === fMonth));
    listWrap.replaceChildren(shown.length ? h('ul', { class: 'list' }, shown.map((i) => {
      const del = h('button', { type: 'button', class: 'btn btn-small btn-link' }, '削除');
      del.addEventListener('click', async () => {
        if (!confirm(`「${i.title}」を削除しますか？\n保存数などの実績も消えます。`)) return;
        try { await api('DELETE', `/api/biz/${bid}/items/${i.id}`); toast('削除しました'); load(); } catch (e) { toast(e.message, 'error'); }
      });
      const notify = h('button', { type: 'button', class: 'btn btn-small btn-ghost' }, 'お知らせ');
      notify.addEventListener('click', () => {
        target = 'savers'; nItem.value = String(i.id); refreshTargets();
        noticeCard.scrollIntoView({ behavior: 'smooth' }); nMsg.focus();
      });
      return h('li', { class: 'post-item' },
        i.image ? h('img', { src: i.image, alt: '', class: 'img-thumb' }) : null,
        h('div', {},
          h('div', { class: 'item-head' }, statusBadge(i.status), h('span', { class: 'badge' }, `${i.month}月`),
            i.category ? h('span', { class: 'badge badge-cat' }, i.category) : null,
            i.isLimited ? h('span', { class: 'badge badge-limited' }, '季節限定') : null,
            i.partner ? h('span', { class: `badge ${i.partner.status === 'approved' ? 'badge-done' : ''}` },
              `🤝 ${i.partner.spotName}${{ pending: '（承認待ち）', declined: '（辞退）', approved: '' }[i.partner.status] || ''}`) : null),
          h('strong', {}, i.title),
          h('div', { class: 'small muted' }, `${i.spotName}・${whenText(i)}`),
          i.eventCoupon ? h('div', { class: 'small' }, `🎁 ${i.eventCoupon}`) : null,
          h('div', { class: 'kpis' },
            h('span', { class: 'kpi', title: '「次やりたい」に保存した人数（かなえた人を含む）' }, '保存 ', h('b', {}, i.saves), '人'),
            h('span', { class: 'kpi', title: 'このスポットに、イベントの月に来訪した数' }, '訪問 ', h('b', {}, i.visits), '回'),
            h('span', { class: 'kpi kpi-main', title: '訪問のうち、このイベントを保存していた人の人数' }, '誘致 ', h('b', {}, i.attracted), '人')),
          h('div', { class: 'row-actions' },
            h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => fill(i) }, '編集'),
            h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => fill(i, { copy: true }) }, '複製'),
            notify, del)));
    })) : emptyNote('条件に合うイベントはありません'));
  }
  const listCard = h('section', { class: 'card' },
    h('h2', {}, '発信中の季節のイベント'),
    h('p', { class: 'small muted' }, '保存＝「次やりたい」に保存した人数／訪問＝イベントの月にスポットへ来訪した数／誘致＝訪問のうち保存していた人の人数（全期間）'),
    h('div', { class: 'filter-row' }, filterBar, fMonthSel), listWrap);

  // おかえり特典（R10）
  const wIn = h('input', { type: 'text', maxlength: 50, value: verify.welcomeBackCoupon || '', placeholder: '例：おかえりコーヒー1杯サービス' });
  const wForm = h('form', { class: 'inline-form', novalidate: true }, wIn, h('button', { type: 'submit', class: 'btn btn-accent' }, '保存'));
  wForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('PUT', `/api/biz/${bid}/welcome`, { coupon: wIn.value });
      toast(r.welcomeBackCoupon ? 'おかえり特典を設定しました' : 'おかえり特典を外しました', 'success');
    } catch (e) { toast(e.message, 'error'); }
  });
  const welcomeCard = h('section', { class: 'card' },
    h('h2', {}, '🏠 おかえり特典'),
    h('p', { class: 'small muted' }, '2 回以上来てくれたのに 180 日以上来ていない人が再訪したとき、自動で付与する特典です。常連の離脱を防ぎます（事業者ごとに 1 つ）。'),
    wForm);
  body.replaceChildren(...[postCard, welcomeCard, partnerCard, noticeCard, listCard].filter(Boolean));
  drawList();
  refreshLive();
  await refreshTargets();
  if (pf.noticeItemId || pf.noticeTarget) { noticeCard.scrollIntoView(); nMsg.focus(); } else if (pf.month) { postCard.scrollIntoView(); f.title.focus(); }
}
