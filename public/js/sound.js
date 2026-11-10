// 効果音（利用者画面だけ）。音のファイルは使わず、ブラウザの Web Audio API でその場で作る。
// 設定は端末ごと（localStorage）。最初はオフ。事業者画面では鳴らさない。
import { store } from './util.js';

const KEY = 'sound';
const GAP = 0.06; // 続けて鳴らすときのすき間（秒）

// 音符：f=高さ(Hz)、f2=終わりの高さ（指定すると滑らかに変わる）、t=始まり(秒)、d=長さ(秒)、type=波の形、g=大きさ
// 小さなスピーカー（スマホ）でも聞こえるよう、低すぎる音は使わない
const PON = [{ f: 380, f2: 170, t: 0, d: 0.13, type: 'sine', g: 0.9 }, { f: 760, f2: 340, t: 0, d: 0.07, type: 'triangle', g: 0.5 }];
const after = (notes, dt) => notes.map((n) => ({ ...n, t: n.t + dt }));

export const SOUNDS = {
  // お祝いの音
  first: [...PON, ...after([{ f: 784, t: 0, d: 0.14, type: 'triangle', g: 0.5 }, { f: 1047, t: 0.12, d: 0.26, type: 'triangle', g: 0.5 }], 0.14)],
  welcome: [...PON, { f: 659, t: 0.14, d: 0.28, type: 'sine', g: 0.5 }],
  stageUp: [...PON, ...after([
    { f: 523, t: 0, d: 0.14, type: 'triangle', g: 0.5 }, { f: 659, t: 0.13, d: 0.14, type: 'triangle', g: 0.5 },
    { f: 784, t: 0.26, d: 0.32, type: 'triangle', g: 0.55 }], 0.14)],
  reward: [
    { f: 1568, t: 0, d: 0.5, type: 'sine', g: 0.35 }, { f: 2093, t: 0.07, d: 0.55, type: 'sine', g: 0.3 },
    { f: 2637, t: 0.14, d: 0.65, type: 'sine', g: 0.25 }],
  route: [
    { f: 392, t: 0, d: 0.16, type: 'triangle', g: 0.5 }, { f: 523, t: 0.16, d: 0.16, type: 'triangle', g: 0.5 },
    { f: 659, t: 0.32, d: 0.16, type: 'triangle', g: 0.5 }, { f: 784, t: 0.48, d: 0.5, type: 'triangle', g: 0.55 }],
  season: [
    { f: 523, t: 0, d: 1.2, type: 'sine', g: 0.3 }, { f: 659, t: 0.2, d: 1.0, type: 'sine', g: 0.3 },
    { f: 784, t: 0.4, d: 0.8, type: 'sine', g: 0.3 }, { f: 1047, t: 0.6, d: 0.6, type: 'sine', g: 0.3 }],
  rank: [
    { f: 262, t: 0, d: 1.2, type: 'triangle', g: 0.35 }, { f: 330, t: 0.04, d: 1.16, type: 'triangle', g: 0.3 },
    { f: 392, t: 0.08, d: 1.12, type: 'triangle', g: 0.3 }, { f: 523, t: 0.12, d: 1.08, type: 'sine', g: 0.35 }],
  // 操作の音（控えめ）
  scan: [{ f: 1320, t: 0, d: 0.09, type: 'square', g: 0.3 }],
  save: [{ f: 620, f2: 880, t: 0, d: 0.14, type: 'sine', g: 0.6 }],
  memory: [{ f: 659, t: 0, d: 0.18, type: 'sine', g: 0.55 }, { f: 880, t: 0.14, d: 0.26, type: 'sine', g: 0.55 }],
  used: [{ f: 340, f2: 180, t: 0, d: 0.18, type: 'sine', g: 0.8 }, { f: 680, f2: 360, t: 0, d: 0.08, type: 'triangle', g: 0.4 }],
  error: [{ f: 262, f2: 208, t: 0, d: 0.22, type: 'triangle', g: 0.6 }],
};

/** その音の長さ（秒） */
export function duration(name) {
  return Math.max(...SOUNDS[name].map((n) => n.t + n.d));
}

/** 来訪の記録の結果から、鳴らす音を順番に決める（画面の並びと同じ順） */
export function celebrationSounds(r) {
  const list = [r.visits === 1 ? 'first' : r.stageUp ? 'stageUp' : 'welcome'];
  if (r.seasonComplete) list.push('season');
  if (r.completedRoutes && r.completedRoutes.length) list.push('route');
  if (r.rewards && r.rewards.length) list.push('reward');
  if (r.rankUp) list.push('rank');
  return list;
}

/** 重ならないように、それぞれの始まりの時刻（秒）を決める */
export function schedule(names) {
  let at = 0;
  return names.map((name) => {
    const item = { name, at };
    at += duration(name) + GAP;
    return item;
  });
}

let ctx = null;
function context() {
  if (ctx) return ctx;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  try { ctx = new AC(); } catch { ctx = null; }
  return ctx;
}

/** 音符を鳴らす。c は AudioContext、at は始まりの時刻（秒） */
export function playNotes(c, notes, at) {
  // 和音で音が割れないよう、最後に音量を抑える部品を通す
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.ratio.value = 12;
  limiter.connect(c.destination);
  const master = c.createGain();
  master.gain.value = 0.8;
  master.connect(limiter);
  for (const n of notes) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    const t0 = at + n.t;
    const release = Math.min(0.06, n.d / 3);
    osc.type = n.type;
    osc.frequency.setValueAtTime(n.f, t0);
    if (n.f2) osc.frequency.exponentialRampToValueAtTime(n.f2, t0 + n.d);
    // すぐ立ち上がり、ゆるやかに弱まり、最後は短く消える（プチッという雑音を防ぐ）
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(n.g, t0 + 0.01);
    gain.gain.linearRampToValueAtTime(n.g * 0.4, t0 + n.d - release);
    gain.gain.linearRampToValueAtTime(0, t0 + n.d);
    osc.connect(gain).connect(master);
    osc.start(t0);
    osc.stop(t0 + n.d + 0.02);
  }
}

export const sound = {
  get enabled() { return store.get(KEY) === '1'; },
  setEnabled(on) {
    store.set(KEY, on ? '1' : '0');
    if (on) this.unlock();
  },
  /** ブラウザは利用者の操作のあとでないと音を出せないので、操作のときに呼んで準備する */
  unlock() {
    if (!this.enabled) return;
    const c = context();
    if (c && c.state === 'suspended') c.resume().catch(() => { /* 無視 */ });
  },
  /** 音を鳴らす。名前を複数渡すと順番に鳴らす。音が出せなくても画面の動きは止めない */
  play(...names) {
    try {
      if (!this.enabled) return;
      if (typeof location !== 'undefined' && location.hash.startsWith('#/business')) return; // 事業者画面は無音
      const c = context();
      if (!c) return;
      if (c.state === 'suspended') c.resume().catch(() => { /* 無視 */ });
      const base = c.currentTime + 0.02;
      for (const s of schedule(names.flat().filter((n) => SOUNDS[n]))) playNotes(c, SOUNDS[s.name], base + s.at);
    } catch { /* 音の失敗は無視する */ }
  },
};
