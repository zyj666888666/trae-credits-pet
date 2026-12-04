'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTraeNotifyWatcher, extractProject } = require('../src/core/traeNotify');

function isoAgo(ms) {
  return new Date(Date.now() - ms).toISOString();
}

function waitLine(ts, sessionId, planItemId, filePath) {
  const payload = { sessionId, planItemId, tailStatusType: 'waiting_confirm' };
  const extra = filePath ? ` "filePath":"${filePath.replace(/\\/g, '\\\\')}"` : '';
  return `${isoAgo(ts)} [info] [ai-chat/v2] [NotificationPort] Waiting confirm detected, scheduling notification: ${JSON.stringify(payload)}${extra}`;
}

function stopLine(ts, sessionId) {
  return `${isoAgo(ts)} [info] [ai-chat/v2] [NotificationPort] Stream stopped, cleaning up: {"sessionId":"${sessionId}","stopType":"complete"}`;
}

function planLine(ts, sessionId) {
  return `${isoAgo(ts)} [info] [ai-chat/v2] [PlanItemHandler] New plan item created {"sessionId":"${sessionId}","planItemId":"pi_new","toolCallName":""}`;
}

function streamLine(ts, sessionId) {
  return `${isoAgo(ts)} [info] [ai-chat/v2] [NotificationPort] Stream started, subscribing to tailStatus: ${sessionId}`;
}

function makeRoot() {
  const root = path.join(os.tmpdir(), `trae-notify-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const run = path.join(root, '20261205T001000');
  fs.mkdirSync(path.join(run, 'window2'), { recursive: true });
  fs.mkdirSync(path.join(run, 'window5'), { recursive: true });
  return { root, run };
}

function makeWatcher(root) {
  const state = { list: [] };
  const watcher = createTraeNotifyWatcher({
    logRootCandidates: [root],
    onChange: (list) => {
      state.list = list;
    },
  });
  return { watcher, state };
}

test('extractProject：从日志里的 filePath 猜出项目名', () => {
  const text = '{"filePath":"d:\\\\Desktop\\\\试试\\\\src\\\\a.js"} {"path":"d:\\\\Desktop\\\\试试\\\\b.js"}';
  assert.equal(extractProject(text), '试试');
  assert.equal(extractProject('{"filePath":"d:\\\\Desktop\\\\trae\\\\credits-pet\\\\main.js"}'), 'trae');
  assert.equal(extractProject('没有路径'), '');
});

test('Watcher：等到确认 → 提醒；收尾事件 → 自动收掉', () => {
  const { root, run } = makeRoot();
  const file = path.join(run, 'window2', 'renderer.log');
  const { watcher, state } = makeWatcher(root);
  fs.writeFileSync(file, waitLine(5000, 's1', 'p1', 'd:\\Desktop\\试试\\a.js') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 1);
  assert.equal(state.list[0].key, 'trae:s1');
  assert.equal(state.list[0].source, 'trae');
  assert.equal(state.list[0].project, '试试');
  assert.match(state.list[0].detail, /试试/);
  fs.appendFileSync(file, stopLine(1000, 's1') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Watcher：确认后任务继续往下跑（新建计划项 / 开新一轮）→ 自动收掉提醒', () => {
  const { root, run } = makeRoot();
  const file = path.join(run, 'window2', 'renderer.log');
  const { watcher, state } = makeWatcher(root);
  fs.writeFileSync(file, waitLine(8000, 's2', 'p1', 'd:\\Desktop\\试试\\a.js') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 1);
  // 用户点了确认，Trae 直接继续跑：没有 Stream stopped，但有新的计划项
  fs.appendFileSync(file, planLine(5000, 's2') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Watcher：新一轮流开始 → 也视为上一条确认已处理', () => {
  const { root, run } = makeRoot();
  const file = path.join(run, 'window5', 'renderer.log');
  const { watcher, state } = makeWatcher(root);
  fs.writeFileSync(file, waitLine(8000, 's3', 'p1', 'd:\\Desktop\\trae\\a.js') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 1);
  fs.appendFileSync(file, streamLine(5000, 's3') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Watcher：超过 45 分钟的旧等待不再提醒', () => {
  const { root, run } = makeRoot();
  const file = path.join(run, 'window2', 'renderer.log');
  const { watcher, state } = makeWatcher(root);
  fs.writeFileSync(file, waitLine(2 * 60 * 60 * 1000, 'old', 'p-old', 'd:\\Desktop\\trae\\a.js') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Watcher：多个窗口同时等，按时间先后排队；同会话新确认覆盖旧的', () => {
  const { root, run } = makeRoot();
  const file2 = path.join(run, 'window2', 'renderer.log');
  const file5 = path.join(run, 'window5', 'renderer.log');
  fs.writeFileSync(file2, waitLine(9000, 'late', 'p2', 'd:\\Desktop\\trae\\a.js') + '\n');
  fs.writeFileSync(file5, waitLine(20000, 'early', 'p5', 'd:\\Desktop\\试试\\b.js') + '\n');
  const { watcher, state } = makeWatcher(root);
  watcher.scanOnce();
  assert.equal(state.list.length, 2);
  assert.equal(state.list[0].sessionId, 'early');
  fs.appendFileSync(file2, waitLine(1000, 'late', 'p2b', 'd:\\Desktop\\trae\\a.js') + '\n');
  watcher.scanOnce();
  assert.equal(state.list.length, 2);
  const late = state.list.find((item) => item.sessionId === 'late');
  assert.equal(late.planItemId, 'p2b');
  fs.rmSync(root, { recursive: true, force: true });
});

test('Watcher：没有 Trae 日志目录时安静地什么都不做', () => {
  const { watcher, state } = makeWatcher(path.join(os.tmpdir(), 'definitely-not-exist-' + process.pid));
  watcher.scanOnce();
  assert.equal(state.list.length, 0);
});
