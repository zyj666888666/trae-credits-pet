'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeLedger, peakInfo, nextSwitchAt, readEvents, aggregateRoundEvents } = require('../src/core/dshUsage');
const dshPlugin = require('../src/plugins/dsh');

const raw = {
  date: '2026-12-02',
  lastBalance: 1186.87,
  todayUsage: 0.99,
  history: { '2026-11-26': 2.1, '2026-12-01': 1.44, '2026-12-02': 0.99 },
  events: [
    { ts: 1000, model: 'deepseek-flash', cost: 0.37716972, tokens: 1780715 },
    { ts: 2000, model: 'deepseek-flash', cost: 0.25, tokens: 9000 },
  ],
};

test('账本能算出余额、今日、近 7 天和最近一轮', () => {
  const now = new Date(2026, 11, 2, 20, 0).getTime();
  const got = normalizeLedger(raw, now, now);
  assert.strictEqual(got.balance, 1186.87);
  assert.strictEqual(got.today, 0.99);
  assert.strictEqual(got.series.length, 7);
  assert.strictEqual(got.series[6].date, '2026-12-02');
  assert.strictEqual(got.series[6].cost, 0.99);
  assert.strictEqual(got.week, 4.53);
  assert.strictEqual(got.lastEvent.model, 'deepseek-flash');
  assert.strictEqual(got.lastEvent.cost, 0.25);
  assert.strictEqual(got.updatedAt, now);
});

test('空账本返回 null，不抛异常', () => {
  assert.strictEqual(normalizeLedger(null, 0, Date.now()), null);
  assert.strictEqual(normalizeLedger(undefined, 0, Date.now()), null);
});

test('没有历史记录时近 7 天都是 0', () => {
  const now = new Date(2026, 11, 2, 20, 0).getTime();
  const got = normalizeLedger({ lastBalance: 10 }, now, now);
  assert.strictEqual(got.today, 0);
  assert.strictEqual(got.week, 0);
  assert.strictEqual(got.lastEvent, null);
});

test('峰谷：工作日 10 点高峰、13 点谷价、周末谷价', () => {
  assert.strictEqual(peakInfo(new Date(2026, 11, 2, 10, 0).getTime()).peak, true);
  assert.strictEqual(peakInfo(new Date(2026, 11, 2, 13, 0).getTime()).peak, false);
  assert.strictEqual(peakInfo(new Date(2026, 11, 5, 10, 0).getTime()).peak, false);
  assert.strictEqual(peakInfo(new Date(2026, 11, 2, 10, 0).getTime()).hint, '12:00 后转谷价');
});

test('峰谷：带上「下一个切换时间」给气泡倒计时用', () => {
  const peak = peakInfo(new Date(2026, 11, 2, 10, 0).getTime());
  assert.strictEqual(peak.nextLabel, '谷价');
  assert.strictEqual(peak.nextAt, new Date(2026, 11, 2, 12, 0, 0, 0).getTime());
  const valley = peakInfo(new Date(2026, 11, 2, 13, 0).getTime());
  assert.strictEqual(valley.nextLabel, '高峰');
  assert.strictEqual(valley.nextAt, new Date(2026, 11, 2, 14, 0, 0, 0).getTime());
  const weekend = peakInfo(new Date(2026, 11, 5, 10, 0).getTime());
  assert.strictEqual(weekend.peak, false);
  assert.strictEqual(weekend.nextLabel, '高峰');
  assert.strictEqual(weekend.nextAt, new Date(2026, 11, 7, 9, 0, 0, 0).getTime());
});

test('nextSwitchAt：早上 8 点等 9 点转高峰，晚上等下一个工作日', () => {
  assert.deepStrictEqual(nextSwitchAt(new Date(2026, 11, 2, 8, 0).getTime()), {
    nextAt: new Date(2026, 11, 2, 9, 0, 0, 0).getTime(),
    nextPeak: true,
  });
  assert.deepStrictEqual(nextSwitchAt(new Date(2026, 11, 2, 20, 0).getTime()), {
    nextAt: new Date(2026, 11, 3, 9, 0, 0, 0).getTime(),
    nextPeak: true,
  });
});

test('DSH 气泡：大泡泡头显示余额和今日，下面只留上一轮', () => {
  const now = new Date(2026, 11, 2, 20, 0).getTime();
  const bubble = dshPlugin.bubble({
    ok: true,
    balance: 1186.87,
    today: 0.99,
    peak: peakInfo(now),
    lastEvent: { ts: now, model: 'deepseek-flash', cost: 0.25, tokens: 9000 },
  });
  assert.strictEqual(bubble.head.title, 'DeepSeek 余额');
  assert.strictEqual(bubble.head.value, '¥1186.87');
  assert.ok(bubble.head.sub.includes('今日'));
  assert.strictEqual(bubble.head.badge.text, '谷');
  assert.strictEqual(bubble.head.badge.tone, 'valley');
  assert.ok(bubble.head.badge.until > now);
  assert.strictEqual(bubble.lines.length, 1);
  assert.ok(bubble.lines[0].startsWith('上一轮 ¥0.25'));
});

test('DSH 气泡：按「显示内容」开关隐藏项', () => {
  const now = new Date(2026, 11, 2, 20, 0).getTime();
  const state = {
    ok: true,
    balance: 1186.87,
    today: 0.99,
    week: 4.53,
    peak: peakInfo(now),
    lastEvent: { ts: now, model: 'deepseek-flash', cost: 0.25, tokens: 9000 },
  };
  // 关掉余额、峰谷、上一轮：大泡泡改用今日已用，下面不再有上一轮
  const lean = dshPlugin.bubble(state, { fields: { balance: false, peak: false, lastRound: false, week: false } });
  assert.strictEqual(lean.head.title, '今日已用');
  assert.strictEqual(lean.head.badge, null);
  assert.deepStrictEqual(lean.lines, []);
  // 打开近 7 天：多一行
  const wide = dshPlugin.bubble(state, { fields: { week: true } });
  assert.strictEqual(wide.lines.length, 2);
  assert.ok(wide.lines[1].startsWith('近 7 天 ¥4.53'));
});

function tempLedger(data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-dsh-'));
  const file = path.join(dir, '.dshw-usage.json');
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  return file;
}

test('readEvents 读出账本里的逐轮明细并按时间排序', () => {
  const file = tempLedger({
    events: [
      { ts: 3000, model: 'deepseek-flash', cost: 0.4, tokens: 300 },
      { ts: 1000, model: 'deepseek-flash', cost: 0.1, tokens: 100 },
      { ts: 0, model: 'bad' },
    ],
  });
  const events = readEvents([file]);
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].ts, 1000);
  assert.strictEqual(events[1].ts, 3000);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('readEvents 找不到账本时返回空数组', () => {
  assert.deepStrictEqual(readEvents([path.join(os.tmpdir(), 'no-such-ledger-xyz.json')]), []);
});

test('aggregateRoundEvents：只算新事件，同一轮多模型合并', () => {
  const events = [
    { ts: 1000, model: 'deepseek-flash', cost: 0.1, tokens: 100 },
    { ts: 5000, model: 'deepseek-flash', cost: 0.2, tokens: 200 },
    { ts: 5000, model: 'deepseek-v4-pro', cost: 0.05, tokens: 50 },
  ];
  const agg = aggregateRoundEvents(events, 1000, 4000);
  assert.strictEqual(agg.count, 2);
  assert.strictEqual(Math.round(agg.cost * 100) / 100, 0.25);
  assert.strictEqual(agg.tokens, 250);
  assert.deepStrictEqual(agg.models, ['deepseek-flash', 'deepseek-v4-pro']);
  assert.strictEqual(agg.maxTs, 5000);
});

test('aggregateRoundEvents：没有新事件返回 null', () => {
  const events = [{ ts: 1000, model: 'deepseek-flash', cost: 0.1, tokens: 100 }];
  assert.strictEqual(aggregateRoundEvents(events, 1000, 0), null);
  assert.strictEqual(aggregateRoundEvents([], 0, 0), null);
});

test('aggregateRoundEvents：太旧的事件被 minTs 挡掉', () => {
  const events = [
    { ts: 1000, model: 'deepseek-flash', cost: 0.1, tokens: 100 },
    { ts: 9000, model: 'deepseek-flash', cost: 0.2, tokens: 200 },
  ];
  const agg = aggregateRoundEvents(events, 500, 5000);
  assert.strictEqual(agg.count, 1);
  assert.strictEqual(agg.maxTs, 9000);
});
