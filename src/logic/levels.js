'use strict';
const fs = require('fs');

/** 段階定義を検証する。不正なら理由つきで例外を投げる。 */
function validateStages(list, key, label) {
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${label} が空です`);
  let prev = 0;
  list.forEach((s, i) => {
    const n = s && s[key];
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${label}[${i}].${key} は正の整数にしてください`);
    if (n <= prev) throw new Error(`${label}[${i}].${key} は前の段階より大きくしてください`);
    if (typeof s.name !== 'string' || s.name.trim() === '') throw new Error(`${label}[${i}].name を入れてください`);
    prev = n;
  });
}

function validateLevels(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error('設定が読み込めません');
  validateStages(cfg.stampStages, 'visits', 'stampStages');
  validateStages(cfg.appRanks, 'completions', 'appRanks');
  return cfg;
}

function loadLevels(file) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`設定ファイル ${file} を読み込めません: ${e.message}`);
  }
  return validateLevels(cfg);
}

/** 回数に対する段階（0 = まだ段階なし） */
function stageFor(count, list, key) {
  let stage = 0;
  list.forEach((s, i) => { if (count >= s[key]) stage = i + 1; });
  return stage;
}

const stampStage = (visits, levels) => stageFor(visits, levels.stampStages, 'visits');
const appRank = (completions, levels) => stageFor(completions, levels.appRanks, 'completions');

module.exports = { loadLevels, validateLevels, stampStage, appRank };
