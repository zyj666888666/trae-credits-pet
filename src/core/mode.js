'use strict';
/** 双形态：Trae 积分 / DSH 记账。自动模式看前台窗口是哪个 App。 */
const MODES = ['auto', 'trae', 'dsh'];
const LABELS = { trae: 'Trae 积分', dsh: 'DSH 记账' };

function baseName(name) {
  const text = String(name || '').toLowerCase().replace(/\\/g, '/');
  return text.slice(text.lastIndexOf('/') + 1).trim();
}

function isTraeExe(name) {
  const n = baseName(name);
  return n === 'trae cn.exe' || n === 'trae cn';
}

function isDshExe(name) {
  const n = baseName(name);
  return n === 'dsh desktop beta.exe' || n === 'dsh desktop beta';
}

/**
 * 算出当前该显示哪种形态。
 * - 手动选了 trae/dsh，就一直用那个
 * - 自动模式跟着前台窗口；前台是别的程序时保持上一次形态，不来回跳
 */
function nextMode(input) {
  const manual = (input && input.manual) || 'auto';
  const current = input && input.current === 'dsh' ? 'dsh' : 'trae';
  if (manual === 'trae' || manual === 'dsh') return manual;
  const foreground = String((input && input.foreground) || '').toLowerCase();
  if (isDshExe(foreground)) return 'dsh';
  if (isTraeExe(foreground)) return 'trae';
  return current;
}

function modeLabel(mode) {
  return LABELS[mode] || LABELS.trae;
}

module.exports = { MODES, nextMode, modeLabel, isTraeExe, isDshExe };