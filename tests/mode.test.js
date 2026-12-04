'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { nextMode, modeLabel, isTraeExe, isDshExe } = require('../src/core/mode');

test('自动形态跟着前台窗口走', () => {
  assert.strictEqual(nextMode({ manual: 'auto', foreground: 'DSH Desktop Beta.exe', current: 'trae' }), 'dsh');
  assert.strictEqual(nextMode({ manual: 'auto', foreground: 'trae cn.exe', current: 'dsh' }), 'trae');
});

test('前台是别的程序时保持上一次形态', () => {
  assert.strictEqual(nextMode({ manual: 'auto', foreground: 'chrome.exe', current: 'dsh' }), 'dsh');
  assert.strictEqual(nextMode({ manual: 'auto', foreground: '', current: 'trae' }), 'trae');
});

test('手动形态忽略前台窗口', () => {
  assert.strictEqual(nextMode({ manual: 'dsh', foreground: 'trae cn.exe', current: 'trae' }), 'dsh');
  assert.strictEqual(nextMode({ manual: 'trae', foreground: 'DSH Desktop Beta.exe', current: 'dsh' }), 'trae');
});

test('进程名判断和标签', () => {
  assert.strictEqual(isDshExe('DSH Desktop Beta.exe'), true);
  assert.strictEqual(isDshExe('dsh desktop beta.exe'), true);
  assert.strictEqual(isTraeExe('Trae CN.exe'), true);
  assert.strictEqual(isTraeExe('chrome.exe'), false);
  assert.strictEqual(modeLabel('dsh'), 'DSH 记账');
  assert.strictEqual(modeLabel('trae'), 'Trae 积分');
});