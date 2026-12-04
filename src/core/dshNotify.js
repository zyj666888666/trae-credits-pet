'use strict';
/**
 * 盯着 DSH 的会话日志，看它是不是在等用户处理：
 *   · 要授权（approval/asked 还没 approval/decided）
 *   · 要选择（ask_user_question 调用还没返回）
 *
 * DSH 的每个会话都落盘成 sessions/<工作区>/<会话>/session.v4.jsonl.zstd，
 * 事件是追加写的，所以外部进程只读轮询就能知道「卡在等用户」。
 * 不改 DSH、不装插件、不需要 DSH 开任何端口。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const QUESTION_TOOL = 'ask_user_question';
const MAX_PENDING_AGE_MS = 45 * 60 * 1000; // 超过 45 分钟还挂着，多半是会话废了，不再提醒
const FILE_FRESH_MS = 3 * 60 * 60 * 1000;  // 3 小时内改过的会话才扫描

function shortText(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function questionTitle(args, count) {
  const list = args && Array.isArray(args.questions) ? args.questions : [];
  const first = list.find((q) => q && (q.question || q.header)) || null;
  if (!first) return 'DSH 在等你选一下';
  const text = shortText(first.question || first.header, 48);
  if (list.length > 1) return `DSH 在等你选（${list.length} 个问题）`;
  return `DSH 在等你选：${text}`;
}

function approvalTitle(data) {
  const tool = shortText((data && (data.toolName || data.name)) || '', 24);
  return tool ? `DSH 等你授权：${tool}` : 'DSH 等你授权';
}

function approvalDetail(data) {
  const reason = shortText(data && data.reason, 120);
  if (reason) return reason;
  return '有个工具要更高的权限，允许之后才会继续';
}

/** 从事件流里算出「现在是不是卡在等用户」；返回所有挂起项，纯函数，方便测试 */
function analyzePending(events) {
  let question = null;
  let approval = null;
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const type = String(event.type || '');
    const data = event.data || {};
    const ts = Number(event.time) || 0;
    if (type === 'turn/start' || type === 'turn/end') {
      question = null;
      approval = null;
      continue;
    }
    if (type === 'tool/call' && String(data.name || data.toolName || '') === QUESTION_TOOL) {
      question = {
        kind: 'question',
        id: String(data.callId || data.id || 'q'),
        root: String(data.callId || ''),
        title: questionTitle(data.arguments, 1),
        detail: '回答之后我才会继续干活',
        ts,
      };
      continue;
    }
    // PTC 里嵌套调用的提问：开始派发时挂起，dispatch 回来（带 answers）时解除
    if (type === 'tool/ptc-dispatch-start' && String(data.name || '') === QUESTION_TOOL) {
      question = {
        kind: 'question',
        id: String(data.subCallId || data.rootCallId || 'q'),
        root: String(data.rootCallId || ''),
        title: questionTitle(data.arguments, 1),
        detail: '回答之后我才会继续干活',
        ts,
      };
      continue;
    }
    if (type === 'tool/ptc-dispatch' && String(data.name || '') === QUESTION_TOOL) {
      if (question && (question.id === String(data.subCallId || '') || question.root === String(data.rootCallId || ''))) question = null;
      continue;
    }
    if (type === 'tool/result') {
      const msg = data.message || {};
      const callId = String(msg.toolCallId || msg.callId || data.callId || '');
      if (question && (!callId || callId === question.id || callId === question.root)) question = null;
      continue;
    }
    if (type === 'approval/asked') {
      approval = {
        kind: 'approval',
        id: String(data.id || 'a'),
        title: approvalTitle(data),
        detail: approvalDetail(data),
        ts,
      };
      continue;
    }
    if (type.indexOf('approval/') === 0 && type !== 'approval/asked') {
      if (approval && (!data.id || String(data.id) === approval.id)) approval = null;
    }
  }
  return [question, approval].filter(Boolean);
}

/** 取最新的一条挂起项（兼容旧调用） */
function analyzeEvents(events) {
  const pending = analyzePending(events);
  if (!pending.length) return null;
  pending.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return pending[0];
}

function decodeSessionFile(file) {
  try {
    const buf = fs.readFileSync(file);
    return zlib.zstdDecompressSync(buf).toString('utf8');
  } catch {
    // 正在写、末尾半截压缩帧解不开：这一轮先跳过，下轮再试
    return null;
  }
}

function parseEvents(text) {
  const events = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // 最后一行可能只写了一半
    }
  }
  return events;
}

function listSessionFiles(sessionsRoot) {
  const files = [];
  let workspaces = [];
  try {
    workspaces = fs.readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    return files;
  }
  const now = Date.now();
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const wsDir = path.join(sessionsRoot, ws.name);
    let sessions = [];
    try {
      sessions = fs.readdirSync(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const s of sessions) {
      if (!s.isDirectory()) continue;
      const file = path.join(wsDir, s.name, 'session.v4.jsonl.zstd');
      let stat = null;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (now - stat.mtimeMs > FILE_FRESH_MS) continue;
      // 目录名就是 DSH 的会话 id：点桌宠时要靠它直接跳到这个会话
      files.push({ file, mtimeMs: stat.mtimeMs, size: stat.size, session: s.name });
    }
  }
  return files;
}

function findSessionsRoot(candidates) {
  for (const dir of candidates) {
    if (!dir) continue;
    try {
      if (fs.statSync(path.join(dir, 'sessions')).isDirectory()) return path.join(dir, 'sessions');
    } catch {
      // 继续试下一个
    }
  }
  return '';
}

/**
 * 每 intervalMs 扫一遍 DSH 会话：把「所有等着用户处理的事」按时间排好回调；
 * 全处理完回调空数组。只读文件；同一个文件内容没变就不重复解压。
 */
function createDshNotifyWatcher(options) {
  const opts = options || {};
  const intervalMs = Math.max(800, Number(opts.intervalMs) || 2500);
  const cache = new Map(); // file -> { mtimeMs, size, pendings }
  let timer = null;
  let lastKey = '';
  let sessionsRoot = '';
  let stopped = false;

  /** 收集所有会话里还挂着的待处理事件，老的排前面：先来先处理 */
  function pickPendings() {
    const list = [];
    const seenKeys = new Set();
    const now = Date.now();
    for (const entry of cache.values()) {
      if (!entry.pendings || !entry.pendings.length) continue;
      const session = entry.session || '';
      if (now - entry.mtimeMs > FILE_FRESH_MS) continue;
      for (const pending of entry.pendings) {
        if (now - (pending.ts || now) > MAX_PENDING_AGE_MS) continue;
        const key = `${pending.kind}:${pending.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        list.push({ ...pending, key, session });
      }
    }
    list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    return list;
  }

  function scanOnce() {
    if (!sessionsRoot) {
      sessionsRoot = findSessionsRoot(opts.homeCandidates || []);
      if (!sessionsRoot) return;
    }
    const seen = new Set();
    for (const item of listSessionFiles(sessionsRoot)) {
      seen.add(item.file);
      const old = cache.get(item.file);
      if (old && old.mtimeMs === item.mtimeMs && old.size === item.size) continue;
      const text = decodeSessionFile(item.file);
      if (text == null) continue;
      const pendings = analyzePending(parseEvents(text));
      cache.set(item.file, { file: item.file, session: item.session, mtimeMs: item.mtimeMs, size: item.size, pendings });
    }
    for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);

    const list = pickPendings();
    const key = list.map((item) => item.key).join('|');
    if (key === lastKey) return;
    lastKey = key;
    if (typeof opts.onChange === 'function') {
      try {
        opts.onChange(list);
      } catch (err) {
        // 回调出错不能把轮询打死
      }
    }
  }

  return {
    start() {
      if (stopped || timer) return;
      scanOnce();
      timer = setInterval(scanOnce, intervalMs);
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    getSessionsRoot() {
      return sessionsRoot;
    },
    scanOnce,
  };
}

module.exports = { analyzeEvents, analyzePending, parseEvents, listSessionFiles, findSessionsRoot, createDshNotifyWatcher, QUESTION_TOOL };