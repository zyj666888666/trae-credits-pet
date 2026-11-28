'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTypingWatcher } = require('../src/core/typing');

test('一直有输入时几秒内进入忙碌状态', () => {
  const watcher = createTypingWatcher();
  let busy = false;
  for (let i = 0; i < 5; i++) {
    busy = watcher.feed(0, i * 350);
  }
  assert.equal(busy, true);
});

test('偶尔点一下鼠标不会进入忙碌', () => {
  const watcher = createTypingWatcher();
  let busy = false;
  for (let t = 0; t <= 20000; t += 350) {
    // 每 2 秒敲一下，中间空闲时间一直涨
    const phase = t % 2000;
    const idle = phase < 700 ? Math.floor(phase / 350) : 10;
    busy = watcher.feed(idle, t);
    assert.equal(busy, false, `t=${t} 不应该忙`);
  }
});

test('停手几秒后从忙碌状态恢复', () => {
  const watcher = createTypingWatcher();
  let busy = false;
  for (let i = 0; i < 5; i++) busy = watcher.feed(0, i * 350);
  assert.equal(busy, true);

  const calm = [[1750, 1], [2100, 2], [2450, 2], [2800, 3], [3150, 4], [3500, 4], [3850, 5], [4200, 6], [4550, 6], [4900, 7], [5250, 8]];
  let result = true;
  for (const [at, idle] of calm) result = watcher.feed(idle, at);
  assert.equal(result, false);
});

test('reset 之后回到空闲', () => {
  const watcher = createTypingWatcher();
  for (let i = 0; i < 5; i++) watcher.feed(0, i * 350);
  assert.equal(watcher.isBusy(), true);
  watcher.reset();
  assert.equal(watcher.isBusy(), false);
  assert.equal(watcher.feed(0, 5000), false);
});
