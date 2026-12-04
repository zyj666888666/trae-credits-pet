'use strict';
/**
 * 桌宠给 DSH 界面插件用的本地小桥：127.0.0.1 上的一个只读 HTTP 服务。
 *
 * 为什么需要它：点桌宠时要「跳到正在等授权/选择的那个会话」，但 Windows 上
 * 合成键盘事件（keybd_event / SendInput）不一定能触发 DSH 的原生快捷键桥。
 * 所以桌宠不按快捷键了，改成在这里推一个序号；DSH 里的客户端插件每秒来问一次，
 * 发现序号变了就自己调 uiWorkspace.openSession(会话id)。
 *
 * 只绑 127.0.0.1；GET /ping、GET /jump 给插件读，POST /push 方便调试。
 * 另外插件每轮会 POST /pending，把「DSH 界面上真正挂着的授权/提问」报上来：
 * 界面自己的待交互表才是准的，比读会话日志可靠，避免日志解析出的假提醒。
 */
const http = require('http');

const HOST = '127.0.0.1';
const DEFAULT_PORTS = [17570, 17571, 17572, 17573, 17574];
const APP = 'dsh-pet-jump';
const MAX_BODY = 64 * 1024;

function createJumpServer(options) {
  const opts = options || {};
  const ports = Array.isArray(opts.ports) && opts.ports.length ? opts.ports : DEFAULT_PORTS;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  let server = null;
  let port = 0;
  let listening = false;
  let seq = 0;
  let targets = [];
  let updatedAt = 0;
  let clientSeen = false;
  let loggedSeq = -1;
  let dryRun = false;
  let pendingItems = [];
  let pendingAt = 0;
  let pendingSig = '';
  const onPending = typeof opts.onPending === 'function' ? opts.onPending : null;

  function snapshot() {
    return { app: APP, seq, targets: targets.slice(), updatedAt, dry: dryRun };
  }

  function push(list, options) {
    dryRun = Boolean(options && options.dry);
    targets = (Array.isArray(list) ? list : [])
      .map((value) => String(value == null ? '' : value).trim())
      .filter(Boolean);
    seq += 1;
    updatedAt = Date.now();
    log(`[jump] push seq=${seq} targets=${targets.join(',') || '(空)'}${dryRun ? ' (dry)' : ''}`);
    return seq;
  }

  function headers(res) {
    // 客户端插件跑在 dsh-app:// 里，跨源读这个接口，必须放开 CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store');
  }

  function sendJson(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  }

  /** 插件报上来的待处理事项（界面里的真实状态） */
  function acceptPending(list) {
    const items = [];
    for (const raw of Array.isArray(list) ? list : []) {
      if (!raw || typeof raw !== 'object') continue;
      const session = String(raw.session || raw.sessionId || '').trim();
      if (!session) continue;
      items.push({
        session,
        kind: String(raw.kind || ''),
        key: String(raw.key || ''),
        title: String(raw.title || ''),
        ts: Number(raw.ts) || 0,
      });
      if (items.length >= 20) break;
    }
    pendingItems = items;
    pendingAt = Date.now();
    const sig = items.map((item) => `${item.session}:${item.kind}:${item.key}`).join('|');
    if (sig !== pendingSig) {
      pendingSig = sig;
      log(`[jump] pending n=${items.length}${items.length ? ' ' + items.map((i) => i.kind || '?').join(',') : ''}`);
    }
    if (onPending) {
      try { onPending(items); } catch (err) { log(`[jump] onPending 出错 ${err && err.message}`); }
    }
    return items.length;
  }

  function readBody(req, done) {
    let body = '';
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      body += chunk.toString('utf8');
      if (body.length > MAX_BODY) tooBig = true;
    });
    req.on('end', () => {
      if (tooBig) { done(new Error('too big'), null); return; }
      let payload = null;
      try { payload = body ? JSON.parse(body) : null; } catch { payload = null; }
      done(null, payload);
    });
    req.on('error', (err) => done(err || new Error('read error'), null));
  }

  function handlePending(req, res) {
    readBody(req, (err, payload) => {
      if (err) { sendJson(res, 400, { ok: false }); return; }
      const count = acceptPending(payload && Array.isArray(payload.items) ? payload.items : []);
      sendJson(res, 200, { ok: true, count });
    });
  }

  function handlePush(req, res) {
    let body = '';
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      body += chunk.toString('utf8');
      if (body.length > MAX_BODY) tooBig = true;
    });
    req.on('end', () => {
      if (tooBig) {
        sendJson(res, 413, { ok: false });
        return;
      }
      let payload = null;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad json' });
        return;
      }
      const list = payload && Array.isArray(payload.targets) ? payload.targets : [];
      const next = push(list, { dry: Boolean(payload && payload.dry) });
      sendJson(res, 200, { ok: true, seq: next });
    });
    req.on('error', () => {
      try { sendJson(res, 400, { ok: false }); } catch {}
    });
  }

  function handleAck(req, res) {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
      if (body.length > MAX_BODY) body = '';
    });
    req.on('end', () => {
      let payload = null;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        payload = null;
      }
      const id = payload && payload.id ? String(payload.id) : '';
      const opened = Boolean(payload && payload.opened);
      const known = Boolean(payload && payload.known);
      log(`[jump] ack id=${id || '(空)'} opened=${opened} known=${known}`);
      sendJson(res, 200, { ok: true });
    });
    req.on('error', () => {
      try { sendJson(res, 400, { ok: false }); } catch {}
    });
  }

  function handle(req, res) {
    headers(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    let pathname = '/';
    try {
      pathname = new URL(String(req.url || '/'), `http://${HOST}`).pathname;
    } catch {
      pathname = '/';
    }
    if (pathname === '/ping') {
      sendJson(res, 200, { ok: true, app: APP, port, seq });
      return;
    }
    if (pathname === '/jump' && req.method === 'GET') {
      if (!clientSeen) {
        clientSeen = true;
        log('[jump] DSH 界面插件已连上本地小桥');
      }
      if (seq !== loggedSeq) {
        loggedSeq = seq;
        log(`[jump] plugin 读到 seq=${seq} targets=${targets.join(',') || '(空)'}`);
      }
      sendJson(res, 200, snapshot());
      return;
    }
    if (pathname === '/push' && req.method === 'POST') {
      handlePush(req, res);
      return;
    }
    if (pathname === '/ack' && req.method === 'POST') {
      handleAck(req, res);
      return;
    }
    if (pathname === '/pending' && req.method === 'POST') {
      handlePending(req, res);
      return;
    }
    if (pathname === '/pending' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, at: pendingAt, items: pendingItems, seq });
      return;
    }
    sendJson(res, 404, { ok: false });
  }

  function listenAt(index) {
    if (index >= ports.length) return Promise.resolve(0);
    const candidate = ports[index];
    return new Promise((resolve) => {
      const s = http.createServer(handle);
      s.once('error', () => {
        try { s.close(); } catch {}
        resolve(listenAt(index + 1));
      });
      s.listen(candidate, HOST, () => {
        server = s;
        port = candidate;
        listening = true;
        log(`[jump] bridge on http://${HOST}:${candidate}`);
        resolve(candidate);
      });
    });
  }

  return {
    /** 起服务；端口被占就往后试下一个。返回真正监听的端口（0 = 全失败） */
    start() {
      if (listening) return Promise.resolve(port);
      return listenAt(0);
    },
    stop() {
      listening = false;
      if (server) {
        try { server.close(); } catch {}
      }
      server = null;
      port = 0;
    },
    isListening() {
      return listening;
    },
    getPort() {
      return port;
    },
    /** 用户在桌宠上点了「去处理」：序号 +1，把要跳过去的会话 id 带上 */
    push,
    /** 插件最近一次报上来的待处理事项；从没报过时 at=0 */
    getPending() {
      return { at: pendingAt, items: pendingItems.slice() };
    },
    acceptPending,
    getState() {
      return snapshot();
    },
  };
}

module.exports = { createJumpServer, DEFAULT_PORTS, APP };