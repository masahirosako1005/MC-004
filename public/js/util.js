// 画面共通の小道具。利用者の入力は必ず textContent で表示する（XSS 対策）。

/** 要素を作る。children の文字列はテキストノードになる */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'hidden' || k === 'disabled' || k === 'checked' || k === 'selected' || k === 'required') el[k] = !!v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** API 呼び出し。変更系は JSON で送る（CSRF 対策の条件） */
/** 事業者コード（S3）：事業者 ID ごとに端末のセッション中だけ覚える */
export const bizCode = {
  get(id) { try { return sessionStorage.getItem(`bizCode:${id}`) || ''; } catch { return ''; } },
  set(id, code) { try { if (code) sessionStorage.setItem(`bizCode:${id}`, code); else sessionStorage.removeItem(`bizCode:${id}`); } catch { /* 無視 */ } },
};

export async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  const bm = /^\/api\/biz\/(\d+)\//.exec(path);
  if (bm) { const c = bizCode.get(bm[1]); if (c) opt.headers['X-Biz-Code'] = c; }
  if (method !== 'GET') {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(path, opt);
  } catch {
    throw new ApiError(0, 'サーバーにつながりません。起動しているか確認してください');
  }
  let data = null;
  try { data = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || '時間をおいてもう一度お試しください');
  return data;
}

/** うまくいかなかったお知らせのときに呼ぶ処理（効果音用。app.js が登録する） */
export const toastHooks = { error: null };

let toastTimer;
export function toast(msg, kind = 'info') {
  if (kind === 'error' && toastHooks.error) toastHooks.error();
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `toast toast-${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

export function openModal(...content) {
  const m = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  body.replaceChildren(...content.flat().filter((x) => x !== null && x !== undefined && x !== false));
  m.querySelector('.modal').classList.remove('modal-present');
  m.hidden = false;
  document.getElementById('modal-close').focus();
}
export function closeModal() {
  document.getElementById('modal').hidden = true;
}

/** localStorage は使えない環境もあるので必ず try/catch */
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無視 */ } },
};

export const STAMP_ICONS = ['○', '🌱', '🌿', '🌷', '🌸', '🍎'];

export function season(month) {
  if (month >= 3 && month <= 5) return { key: 'spring', name: '春', icon: '🌸' };
  if (month >= 6 && month <= 8) return { key: 'summer', name: '夏', icon: '🌻' };
  if (month >= 9 && month <= 11) return { key: 'autumn', name: '秋', icon: '🍁' };
  return { key: 'winter', name: '冬', icon: '❄️' };
}

export function fmtDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  return `${y}年${m}月${day}日`;
}

export function emptyNote(text) {
  return h('p', { class: 'empty' }, text);
}
