'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createJumpServer } = require('../src/core/jumpServer');

async function getJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

test('本地小桥：起服务、/ping 认得自己、/jump 初始序号为 0', async (t) => {
  const server = createJumpServer({ ports: [0] });
  const port = await server.start();
  if (!port) {
    t.skip('本地端口起不来，跳过');
    return;
  }
  assert.ok(port > 0);
  assert.ok(server.isListening());
  const ping = await getJson(`http://127.0.0.1:${port}/ping`);
  assert.strictEqual(ping.status, 200);
  assert.strictEqual(ping.body.app, 'dsh-pet-jump');
  assert.strictEqual(ping.body.port, port);
  const jump = await getJson(`http://127.0.0.1:${port}/jump`);
  assert.strictEqual(jump.status, 200);
  assert.strictEqual(jump.body.seq, 0);
  assert.deepStrictEqual(jump.body.targets, []);
  // 客户端插件跑在别的源里，必须带 CORS 头
  assert.strictEqual(jump.headers.get('access-control-allow-origin'), '*');
  server.stop();
});

test('推一次就序号 +1，并带上要跳的会话 id（空值会被丢掉）', async (t) => {
  const server = createJumpServer({ ports: [0] });
  const port = await server.start();
  if (!port) { t.skip('本地端口起不来，跳过'); return; }
  const seq1 = server.push(['session-a', '', 'session-b', null, '   ']);
  assert.strictEqual(seq1, 1);
  const jump = await getJson(`http://127.0.0.1:${port}/jump`);
  assert.strictEqual(jump.body.seq, 1);
  assert.deepStrictEqual(jump.body.targets, ['session-a', 'session-b']);
  assert.ok(jump.body.updatedAt > 0);
  const seq2 = server.push([]);
  assert.strictEqual(seq2, 2);
  const again = await getJson(`http://127.0.0.1:${port}/jump`);
  assert.strictEqual(again.body.seq, 2);
  assert.deepStrictEqual(again.body.targets, []);
  server.stop();
});

test('只认 /ping 和 /jump，其它路径 404；停掉以后不再监听', async (t) => {
  const server = createJumpServer({ ports: [0] });
  const port = await server.start();
  if (!port) { t.skip('本地端口起不来，跳过'); return; }
  const notFound = await fetch(`http://127.0.0.1:${port}/anything`);
  assert.strictEqual(notFound.status, 404);
  server.stop();
  assert.strictEqual(server.isListening(), false);
  let failed = false;
  try {
    await fetch(`http://127.0.0.1:${port}/ping`);
  } catch {
    failed = true;
  }
  assert.strictEqual(failed, true);
});