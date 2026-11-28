'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { applySample } = require('../src/core/session');

test('第一次采样建立基线，用量为 0', () => {
  const s = applySample(null, { sessionId: 'a', consumed: 100, at: 1 });
  assert.equal(s.sessionId, 'a');
  assert.equal(s.baseConsumed, 100);
  assert.equal(s.usedInSession, 0);
});

test('同一会话内累加用量', () => {
  let s = applySample(null, { sessionId: 'a', consumed: 100, at: 1 });
  s = applySample(s, { sessionId: 'a', consumed: 130, at: 2 });
  assert.equal(s.usedInSession, 30);
  s = applySample(s, { sessionId: 'a', consumed: 160, at: 3 });
  assert.equal(s.usedInSession, 60);
});

test('切换会话后重新建立基线', () => {
  let s = applySample(null, { sessionId: 'a', consumed: 100, at: 1 });
  s = applySample(s, { sessionId: 'a', consumed: 150, at: 2 });
  s = applySample(s, { sessionId: 'b', consumed: 150, at: 3 });
  assert.equal(s.sessionId, 'b');
  assert.equal(s.usedInSession, 0);
  assert.equal(s.baseConsumed, 150);
});

test('用量回退时不会出现负数', () => {
  let s = applySample(null, { sessionId: 'a', consumed: 100, at: 1 });
  s = applySample(s, { sessionId: 'a', consumed: 80, at: 2 });
  assert.equal(s.usedInSession, 0);
});
