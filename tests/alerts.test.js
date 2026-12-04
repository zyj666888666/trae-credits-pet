'use strict';
const test = require('node:test');
const assert = require('node:assert');

const { collectAlerts, pickQuip, dayKeyOf, money, PEAK_PRE_MS, QUIPS } = require('../src/core/alerts');

function ctx(overrides) {
  return {
    mode: 'dsh',
    now: new Date(2026, 11, 2, 10, 0, 0).getTime(), // 2026-12-02（周三）上午 10 点，高峰
    dsh: { ok: true, balance: 1000, today: 0, week: 0 },
    trae: { ok: true, remaining: 2000, daily: { today: 0 } },
    settings: {},
    sent: {},
    lastPeakLabel: null,
    ...overrides,
  };
}

function keys(result) {
  return result.alerts.map((alert) => alert.key);
}

test('今日预算：DSH 按元，超过就提醒', () => {
  const result = collectAlerts(ctx({
    dsh: { ok: true, balance: 1000, today: 12.5, week: 40 },
    settings: { budgetOn: true, budgetDsh: 10 },
  }));
  const alert = result.alerts.find((item) => item.kind === 'budget');
  assert.ok(alert, '应该有一条预算提醒');
  assert.strictEqual(alert.key, `budget:dsh:${result.day}`);
  assert.ok(alert.lines[0].includes('¥10.00'), alert.lines[0]);
});

test('今日预算：Trae 按分，超过就提醒', () => {
  const result = collectAlerts(ctx({
    mode: 'trae',
    trae: { ok: true, remaining: 9000, daily: { today: 620 } },
    settings: { budgetOn: true, budgetTrae: 500 },
  }));
  const alert = result.alerts.find((item) => item.kind === 'budget');
  assert.ok(alert, '应该有一条积分预算提醒');
  assert.strictEqual(alert.key, `budget:trae:${result.day}`);
  assert.ok(alert.lines[0].includes('620'), alert.lines[0]);
});

test('今日预算：没超预算不提醒', () => {
  const result = collectAlerts(ctx({
    dsh: { ok: true, balance: 1000, today: 3, week: 9 },
    settings: { budgetOn: true, budgetDsh: 10 },
  }));
  assert.deepStrictEqual(result.alerts.filter((item) => item.kind === 'budget'), []);
});

test('余额过低：DSH 余额低于预警线提醒', () => {
  const result = collectAlerts(ctx({
    dsh: { ok: true, balance: 20, today: 1, week: 2 },
    settings: { lowAlertOn: true, lowBalanceDsh: 50, budgetOn: false },
  }));
  const alert = result.alerts.find((item) => item.kind === 'low');
  assert.ok(alert);
  assert.strictEqual(alert.key, `low:dsh:${result.day}`);
  assert.ok(alert.lines[0].includes('¥20.00'));
});

test('余额过低：Trae 积分低于预警线提醒，并提示积分包快过期', () => {
  const low = collectAlerts(ctx({
    mode: 'trae',
    trae: { ok: true, remaining: 80, daily: { today: 0 }, expiring: [] },
    settings: { lowAlertOn: true, lowBalance: 100, budgetOn: false },
  }));
  assert.ok(low.alerts.some((item) => item.key === `low:trae:${low.day}`));

  const expiring = collectAlerts(ctx({
    mode: 'trae',
    trae: { ok: true, remaining: 5000, daily: { today: 0 }, expiring: [{ daysLeft: 2 }] },
    settings: { lowAlertOn: true, lowBalance: 100, budgetOn: false },
  }));
  const alert = expiring.alerts.find((item) => item.kind === 'low');
  assert.ok(alert);
  assert.ok(alert.lines[0].includes('2 天后到期'), alert.lines[0]);
});

test('峰谷：转价前 10 分钟内提醒一次', () => {
  const now = new Date(2026, 11, 2, 11, 55, 0).getTime(); // 周三 11:55，5 分钟后转谷价
  const result = collectAlerts(ctx({ now, settings: { peakNotifyOn: true } }));
  const alert = result.alerts.find((item) => item.kind === 'peak');
  assert.ok(alert, '应该有一条峰谷提醒');
  assert.ok(alert.key.startsWith(`peakPre:${result.day}:`), alert.key);
  assert.ok(alert.lines[0].includes('5 分钟'), alert.lines[0]);
  assert.ok(PEAK_PRE_MS >= 5 * 60 * 1000);
});

test('峰谷：提前提醒只限 10 分钟内', () => {
  const now = new Date(2026, 11, 2, 11, 0, 0).getTime(); // 还有 60 分钟
  const result = collectAlerts(ctx({ now, settings: { peakNotifyOn: true } }));
  assert.deepStrictEqual(result.alerts.filter((item) => item.kind === 'peak'), []);
});

test('峰谷：价格真的切换时提醒一次', () => {
  const now = new Date(2026, 11, 2, 12, 1, 0).getTime(); // 周三 12:01，刚转谷价
  const result = collectAlerts(ctx({ now, lastPeakLabel: '高峰', settings: { peakNotifyOn: true } }));
  const alert = result.alerts.find((item) => item.kind === 'peak');
  assert.ok(alert, '应该有一条切换提醒');
  assert.ok(alert.key.includes('谷价'), alert.key);
  assert.strictEqual(result.peakLabel, '谷价');
});

test('峰谷：只在 DSH 形态提醒，Trae 形态不提醒', () => {
  const now = new Date(2026, 11, 2, 11, 55, 0).getTime();
  const result = collectAlerts(ctx({ now, mode: 'trae', settings: { peakNotifyOn: true } }));
  assert.deepStrictEqual(result.alerts.filter((item) => item.kind === 'peak'), []);
});

test('已经提醒过的不会再弹', () => {
  const day = dayKeyOf(new Date(2026, 11, 2, 10, 0, 0).getTime());
  const result = collectAlerts(ctx({
    dsh: { ok: true, balance: 1000, today: 12.5, week: 40 },
    settings: { budgetOn: true, budgetDsh: 10 },
    sent: { [`budget:dsh:${day}`]: true },
  }));
  assert.deepStrictEqual(result.alerts.filter((item) => item.kind === 'budget'), []);
});

test('关掉开关就不提醒', () => {
  const result = collectAlerts(ctx({
    dsh: { ok: true, balance: 1, today: 99, week: 200 },
    settings: { budgetOn: false, lowAlertOn: false, peakNotifyOn: false },
  }));
  assert.deepStrictEqual(result.alerts, []);
});

test('点桌宠台词：两种形态都有，且尽量不重复上一句', () => {
  assert.ok(QUIPS.dsh.length > 3);
  assert.ok(QUIPS.trae.length > 3);
  const last = QUIPS.dsh[0];
  for (let i = 0; i < 20; i += 1) assert.notStrictEqual(pickQuip('dsh', last), last);
  assert.ok(pickQuip('trae', '').length > 0);
  assert.ok(pickQuip('dsh', '').length > 0);
  assert.ok(pickQuip('other', '').length > 0); // 未知形态退回 Trae 台词
  assert.ok(money(12.345) === '¥12.35');
});
