'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createProjectUsage } = require('../src/core/project');

function tempUsageFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-usage-'));
  return path.join(dir, 'usage.json');
}

const PROJECT = { path: 'd:\\Desktop\\demo', name: 'demo' };
const AT = new Date(2026, 10, 30, 15, 0, 0).getTime();

test('第一次刷新只记基线，不把历史消耗算进来', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(5550.48, PROJECT, [{ id: 'a', used: 688.67 }], AT);
  assert.strictEqual(usage.getToday(AT), 0);
  assert.strictEqual(usage.getUsed(PROJECT.path), 0);
});

test('同一个包用量增长时，增量记到当天和当前项目', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(1000, PROJECT, [{ id: 'a', used: 100 }], AT);
  usage.observe(1012.5, PROJECT, [{ id: 'a', used: 112.5 }], AT + 60000);
  assert.strictEqual(usage.getToday(AT + 60000), 12.5);
  assert.strictEqual(usage.getUsed(PROJECT.path), 12.5);
});

test('积分包过期消失不会倒扣，也不会让后面的消耗重复记账', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  // 签到包当天用掉 61.8
  usage.observe(1000, PROJECT, [{ id: 'checkin', used: 61.8 }], AT);
  usage.observe(1060.8, PROJECT, [
    { id: 'checkin', used: 122.6 },
  ], AT + 60000);
  // 第二天签到包过期，从接口里消失；剩余包继续消耗 30 分
  usage.observe(900, PROJECT, [{ id: 'big', used: 500 }], AT + 86400000);
  usage.observe(930, PROJECT, [{ id: 'big', used: 530 }], AT + 86400000 + 60000);
  assert.strictEqual(usage.getToday(AT + 60000), 60.8);
  assert.strictEqual(usage.getToday(AT + 86400000 + 60000), 30);
  assert.strictEqual(usage.getUsed(PROJECT.path), 90.8);
});

test('新出现的包自带用量时只当起点，不算新消耗', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(500, PROJECT, [{ id: 'big', used: 10 }], AT);
  // 认证奖励到账，接口里这个包已经显示用了 688
  usage.observe(1188, PROJECT, [
    { id: 'big', used: 10 },
    { id: 'cert', used: 688 },
  ], AT + 60000);
  assert.strictEqual(usage.getToday(AT + 60000), 0);
  // 之后这个包继续用才算
  usage.observe(1200, PROJECT, [
    { id: 'big', used: 10 },
    { id: 'cert', used: 700 },
  ], AT + 120000);
  assert.strictEqual(usage.getToday(AT + 120000), 12);
});

test('没有包明细时退回总量差值，且不会记负数', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(1000, PROJECT, null, AT);
  usage.observe(1020, PROJECT, null, AT + 60000);
  assert.strictEqual(usage.getToday(AT + 60000), 20);
  usage.observe(980, PROJECT, null, AT + 120000);
  assert.strictEqual(usage.getToday(AT + 120000), 20);
});

test('换了项目之后，新消耗记到新项目名下', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  const other = { path: 'd:\\Desktop\\other', name: 'other' };
  usage.observe(100, PROJECT, [{ id: 'a', used: 0 }], AT);
  usage.observe(150, PROJECT, [{ id: 'a', used: 50 }], AT + 60000);
  usage.observe(150, other, [{ id: 'a', used: 50 }], AT + 120000);
  usage.observe(170, other, [{ id: 'a', used: 70 }], AT + 180000);
  assert.strictEqual(usage.getUsed(PROJECT.path), 50);
  assert.strictEqual(usage.getUsed(other.path), 20);
});

test('两个账号的用量分开记账', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(100, PROJECT, [{ id: 'a', used: 0 }], AT, 'u1');
  usage.observe(150, PROJECT, [{ id: 'a', used: 50 }], AT + 60000, 'u1');
  usage.observe(900, PROJECT, [{ id: 'b', used: 10 }], AT + 120000, 'u2');
  usage.observe(940, PROJECT, [{ id: 'b', used: 50 }], AT + 180000, 'u2');
  assert.strictEqual(usage.getToday(AT + 60000, 'u1'), 50);
  assert.strictEqual(usage.getUsed(PROJECT.path, 'u1'), 50);
  assert.strictEqual(usage.getToday(AT + 180000, 'u2'), 40);
  assert.strictEqual(usage.getUsed(PROJECT.path, 'u2'), 40);
});

test('切到另一个号再切回来，不会把旧消耗重复记一遍', () => {
  const file = tempUsageFile();
  const usage = createProjectUsage(file);
  usage.observe(100, PROJECT, [{ id: 'a', used: 0 }], AT, 'u1');
  usage.observe(150, PROJECT, [{ id: 'a', used: 50 }], AT + 60000, 'u1');
  // 切到 u2 用了一阵
  usage.observe(900, PROJECT, [{ id: 'b', used: 10 }], AT + 120000, 'u2');
  usage.observe(940, PROJECT, [{ id: 'b', used: 50 }], AT + 180000, 'u2');
  // 切回 u1，包和用量都没变；再多用 5 分
  usage.observe(150, PROJECT, [{ id: 'a', used: 50 }], AT + 240000, 'u1');
  usage.observe(155, PROJECT, [{ id: 'a', used: 55 }], AT + 300000, 'u1');
  assert.strictEqual(usage.getToday(AT + 300000, 'u1'), 55);
  assert.strictEqual(usage.getUsed(PROJECT.path, 'u1'), 55);
  assert.strictEqual(usage.getToday(AT + 300000, 'u2'), 40);
});

test('旧版账本第一次刷新时归到当前账号', () => {
  const file = tempUsageFile();
  fs.writeFileSync(file, JSON.stringify({
    lastConsumed: 100,
    lastProject: PROJECT.path,
    packUsed: { a: 10 },
    projects: { [PROJECT.path]: { name: 'demo', used: 30, since: AT } },
    daily: { '2026-11-30': 30 },
  }), 'utf8');
  const usage = createProjectUsage(file);
  // 第一次刷新（observe）时才把旧账归到当前账号
  usage.observe(100, PROJECT, [{ id: 'a', used: 10 }], AT, 'u1');
  assert.strictEqual(usage.getToday(AT, 'u1'), 30);
  assert.strictEqual(usage.getUsed(PROJECT.path, 'u1'), 30);
  assert.strictEqual(usage.getToday(AT, 'u2'), 0);
});
