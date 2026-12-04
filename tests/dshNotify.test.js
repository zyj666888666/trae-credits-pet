'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('node:zlib');
const os = require('node:os');
const { analyzeEvents, analyzePending, createDshNotifyWatcher } = require('../src/core/dshNotify');

function ev(type, data, time) {
  // 默认用当前时间：提醒有时间窗口（45 分钟内），写死的时间会过期导致假失败
  return { type, data: data || {}, time: time || Date.now() };
}

test('授权请求挂起，处理完解除', () => {
  const asked = ev('approval/asked', { id: 'a1', toolName: 'pwsh', reason: 'escalate sandbox to danger-full-access: 需要部署' });
  const pending = analyzeEvents([ev('turn/start'), asked]);
  assert.strictEqual(pending.kind, 'approval');
  assert.strictEqual(pending.id, 'a1');
  assert.match(pending.title, /pwsh/);
  assert.strictEqual(analyzeEvents([ev('turn/start'), asked, ev('approval/decided', { id: 'a1', outcome: 'allowed-once' })]), null);
  assert.strictEqual(analyzeEvents([ev('turn/start'), asked, ev('turn/end')]), null);
});

test('直接提问：tool/call 挂起，tool/result 解除', () => {
  const call = ev('tool/call', { name: 'ask_user_question', callId: 'c1', arguments: { questions: [{ id: 'q', question: '选哪个？', options: [] }] } });
  const pending = analyzeEvents([ev('turn/start'), call]);
  assert.strictEqual(pending.kind, 'question');
  assert.strictEqual(pending.id, 'c1');
  assert.match(pending.title, /选哪个/);
  assert.strictEqual(analyzeEvents([ev('turn/start'), call, ev('tool/result', { message: { toolCallId: 'c1' } })]), null);
});

test('run_code 里嵌套提问：dispatch-start 挂起，dispatch 解除', () => {
  const start = ev('tool/ptc-dispatch-start', { rootCallId: 'r1', subCallId: 'r1:ptc:1', name: 'ask_user_question', arguments: { questions: [{ id: 'a', question: '要 A 还是 B？' }, { id: 'b', question: '再来一个' }] } });
  const pending = analyzeEvents([ev('turn/start'), start]);
  assert.strictEqual(pending.kind, 'question');
  assert.match(pending.title, /2 个问题/);
  const done = ev('tool/ptc-dispatch', { rootCallId: 'r1', subCallId: 'r1:ptc:1', name: 'ask_user_question', content: [{ type: 'text', text: '{"answers":[]}' }] });
  assert.strictEqual(analyzeEvents([ev('turn/start'), start, done]), null);
  assert.strictEqual(analyzeEvents([ev('turn/start'), start, ev('tool/result', { message: { toolCallId: 'r1' } })]), null);
});

test('同时有授权和提问时：analyzeEvents 取最新，analyzePending 全给', () => {
  const asked = ev('approval/asked', { id: 'a1', toolName: 'pwsh' }, 1000);
  const call = ev('tool/call', { name: 'ask_user_question', callId: 'c1', arguments: { questions: [{ question: '选一个' }] } }, 2000);
  const events = [ev('turn/start', {}, 900), asked, call];
  const pending = analyzeEvents(events);
  assert.strictEqual(pending.kind, 'question');
  const all = analyzePending(events);
  assert.strictEqual(all.length, 2);
  assert.strictEqual(all.map((item) => item.kind).sort().join(','), 'approval,question');
});

function makeTmpDir() {
  for (const base of [process.env.PET_TEST_TMP, os.tmpdir(), __dirname]) {
    if (!base) continue;
    try {
      return fs.mkdtempSync(path.join(base, '.tmp-notify-'));
    } catch {
      // 换个位置再试
    }
  }
  return null;
}

function writeSession(file, events) {
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(text, 'utf8')));
}

test('轮询器能读会话文件，并在处理完之后自动解除', (t) => {
  const root = makeTmpDir();
  if (!root) {
    t.skip('没有可写的临时目录，跳过');
    return;
  }
  const ws = path.join(root, 'sessions', '--D-Test--');
  const dir = path.join(ws, 'session-1');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const asked = ev('approval/asked', { id: 'a9', toolName: 'pwsh' });
  writeSession(file, [ev('turn/start'), asked]);
  const seen = [];
  const watcher = createDshNotifyWatcher({
    homeCandidates: [root],
    intervalMs: 800,
    onChange: (list) => seen.push(list),
  });
  watcher.start();
  watcher.stop();
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].length, 1);
  assert.strictEqual(seen[0][0].kind, 'approval');
  assert.strictEqual(seen[0][0].key, 'approval:a9');
  // 会话目录名要一起带出来：点桌宠要用它直接跳到这个会话
  assert.strictEqual(seen[0][0].session, 'session-1');
  writeSession(file, [ev('turn/start'), asked, ev('approval/decided', { id: 'a9' })]);
  watcher.scanOnce();
  assert.strictEqual(seen.length, 2);
  assert.deepStrictEqual(seen[1], []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('多个会话都有待处理时：按时间排队一起给，先来的排前面', (t) => {
  const root = makeTmpDir();
  if (!root) {
    t.skip('没有可写的临时目录，跳过');
    return;
  }
  const sessionsRoot = path.join(root, 'sessions', '--D-Test--');
  const dirA = path.join(sessionsRoot, 'session-a');
  const dirB = path.join(sessionsRoot, 'session-b');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  const base = Date.now();
  writeSession(path.join(dirA, 'session.v4.jsonl.zstd'), [
    ev('turn/start', {}, base - 3000),
    ev('approval/asked', { id: 'a-old', toolName: 'pwsh' }, base - 2000),
  ]);
  writeSession(path.join(dirB, 'session.v4.jsonl.zstd'), [
    ev('turn/start', {}, base - 2500),
    ev('tool/call', { name: 'ask_user_question', callId: 'c-new', arguments: { questions: [{ question: '选哪个' }] } }, base - 1000),
  ]);
  const seen = [];
  const watcher = createDshNotifyWatcher({
    homeCandidates: [root],
    intervalMs: 800,
    onChange: (list) => seen.push(list),
  });
  watcher.start();
  watcher.stop();
  assert.strictEqual(seen.length, 1);
  const list = seen[0];
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].key, 'approval:a-old');
  assert.strictEqual(list[1].key, 'question:c-new');
  assert.deepStrictEqual(list.map((item) => item.session), ['session-a', 'session-b']);
  fs.rmSync(root, { recursive: true, force: true });
});
