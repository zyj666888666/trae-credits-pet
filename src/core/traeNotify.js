'use strict';
/**
 * 盯着 Trae CN 的日志，看它是不是在等用户确认。
 *
 * Trae 的 AI 聊天面板是远程 webview，它的 console 会转发进 renderer.log；
 * 任务尾部状态变成「等待确认」时，聊天页的 NotificationPort 会打一行
 *   [NotificationPort] Waiting confirm detected, scheduling notification: {sessionId, planItemId, tailStatusType}
 * 用户处理完之后，同一个 sessionId 会收到
 *   [NotificationPort] Stream stopped, cleaning up: {sessionId, stopType}
 * 就靠这一对事件判断「现在有没有在等用户」。
 *
 * 日志位置：%APPDATA%\Trae CN\logs\<每次启动的时间戳目录>\window<N>\renderer.log
 * 时间戳目录按 mtime 取最新的；新事件只写当前 renderer.log（太大轮转成 .1 时才会丢一两行，概率极低）。
 */
const fs = require('fs');
const path = require('path');

const WAIT_MARK = 'Waiting confirm detected';
const STOP_MARK = 'Stream stopped, cleaning up';
// 用户确认之后，Trae 往往不是「停流」，而是直接继续往下跑（新建计划项 / 开新一轮流）。
// 这两种行都说明刚才的等待已经解决了，必须把提醒清掉，否则气泡会一直挂着。
const RESUME_PLAN_MARK = 'New plan item created';
const RESUME_STREAM_MARK = 'Stream started, subscribing to tailStatus:';
const MAX_PENDING_AGE_MS = 45 * 60 * 1000;   // 超过 45 分钟还没收尾的，多半是日志断了，不再提醒
const BACKFILL_BYTES = 6 * 1024 * 1024;      // 冷启动回看最近 6MB，接上已经憋着的提醒，别把几天的旧事件全翻出来
const POLL_MS = 2000;

function candidateRoots(list) {
  if (Array.isArray(list) && list.length) return list.filter(Boolean);
  const appData = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
  return [path.join(appData, 'Trae CN', 'logs')];
}

function findTraeLogRoot(candidates) {
  for (const root of candidateRoots(candidates)) {
    try {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) return root;
    } catch {
      // 换下一个
    }
  }
  return '';
}

/** 最新一次 Trae 启动的日志目录（目录名是启动时间，不是事件时间，所以按 mtime 选） */
function latestRunDir(root) {
  if (!root) return '';
  let names = [];
  try {
    names = fs.readdirSync(root).filter((name) => /^\d{8}T\d{6}$/.test(name));
  } catch {
    return '';
  }
  let best = '';
  let bestMs = -1;
  for (const name of names) {
    try {
      const stat = fs.statSync(path.join(root, name));
      if (stat.mtimeMs > bestMs) {
        bestMs = stat.mtimeMs;
        best = name;
      }
    } catch {
      // 读不到就跳过
    }
  }
  return best ? path.join(root, best) : '';
}

function parseTimestamp(line) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:[+-]\d{2}:\d{2}|Z))/.exec(line || '');
  if (!match) return 0;
  const ts = Date.parse(match[1]);
  return Number.isFinite(ts) ? ts : 0;
}

function jsonAfter(line, from) {
  const start = line.indexOf('{', from);
  if (start < 0) return null;
  const end = line.lastIndexOf('}');
  if (end <= start) return null;
  try {
    return JSON.parse(line.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 从一段日志里猜这个窗口开的是哪个项目（取出现最多的前三级路径） */
function extractProject(text) {
  if (!text) return '';
  const counts = new Map();
  const re = /"(?:filePath|path|uri)":"([^"]{4,400})"/g;
  let match = null;
  let seen = 0;
  while ((match = re.exec(text)) !== null && seen < 4000) {
    seen += 1;
    let raw = match[1];
    if (/^file:/i.test(raw)) raw = raw.replace(/^file:\/{2,3}/i, '');
    raw = raw.replace(/\\\\/g, '\\').replace(/\//g, '\\');
    if (!/^[a-zA-Z]:\\/.test(raw)) continue;
    const segs = raw.split('\\').filter(Boolean);
    if (segs.length < 3) continue;
    const prefix = segs.slice(0, 3).join('\\');
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [prefix, count] of counts) {
    if (count > bestCount) {
      best = prefix;
      bestCount = count;
    }
  }
  if (!best) return '';
  const segs = best.split('\\');
  return segs[segs.length - 1] || '';
}

function readChunk(file, offset, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const n = fs.readSync(fd, buf, read, size - read, offset + read);
      if (!n) break;
      read += n;
    }
    return buf.toString('utf8', 0, read);
  } finally {
    fs.closeSync(fd);
  }
}

function readTail(file, bytes) {
  try {
    const stat = fs.statSync(file);
    const len = Math.min(stat.size, bytes);
    if (len <= 0) return '';
    return readChunk(file, stat.size - len, len);
  } catch {
    return '';
  }
}

function createTraeNotifyWatcher(options) {
  const opts = options || {};
  const intervalMs = opts.intervalMs || POLL_MS;
  const maxAgeMs = opts.maxAgeMs || MAX_PENDING_AGE_MS;
  const backfillBytes = opts.backfillBytes || BACKFILL_BYTES;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const roots = candidateRoots(opts.logRootCandidates);

  const offsets = new Map();   // renderer.log -> 读到哪了
  const projectCache = new Map();  // windowN -> 项目名
  const pending = new Map();   // key -> { ... }
  let timer = null;
  let stopped = false;
  let runDir = '';
  let lastKeys = '\u0000';

  function resetForRun(nextRun) {
    runDir = nextRun;
    offsets.clear();
    projectCache.clear();
    log(`[trae] 运行目录 ${path.basename(nextRun)}`);
  }

  function projectOf(file, win, chunk) {
    let project = extractProject(chunk);
    if (!project) project = projectCache.get(win) || '';
    if (!project) project = extractProject(readTail(file, 1500 * 1024));
    if (project) projectCache.set(win, project);
    return project;
  }

  function processFile(file, win) {
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      return false;
    }
    let offset = offsets.get(file);
    if (offset === undefined) {
      offset = Math.max(0, stat.size - backfillBytes);
    } else if (stat.size < offset) {
      offset = 0;   // 文件被轮转/截断了，从头读
    }
    if (stat.size <= offset) {
      offsets.set(file, stat.size);
      return false;
    }
    let chunk = '';
    try {
      chunk = readChunk(file, offset, stat.size - offset);
    } catch {
      return false;
    }
    offsets.set(file, stat.size);
    const now = Date.now();
    let changed = false;
    const project = projectOf(file, win, chunk);
    for (const line of chunk.split('\n')) {
      if (!line) continue;
      let mark = line.indexOf(WAIT_MARK);
      if (mark >= 0) {
        const data = jsonAfter(line, mark);
        if (!data || !data.sessionId) continue;
        const ts = parseTimestamp(line) || now;
        if (now - ts > maxAgeMs) continue;
        const key = `trae:${data.sessionId}`;
        const prev = pending.get(key);
        if (prev && prev.planItemId === data.planItemId && prev.ts === ts) continue;
        pending.set(key, {
          key,
          kind: 'trae',
          source: 'trae',
          title: 'Trae 在等你确认',
          detail: project ? `项目：${project} · 点我切过去` : '点我切过去',
          ts,
          sessionId: String(data.sessionId),
          planItemId: data.planItemId || '',
          win,
          project,
        });
        changed = true;
        log(`[trae] 等确认 ${win} session=${data.sessionId} project=${project || '?'} ts=${new Date(ts).toISOString()}`);
        continue;
      }
      mark = line.indexOf(STOP_MARK);
      if (mark >= 0) {
        const data = jsonAfter(line, mark);
        if (!data || !data.sessionId) continue;
        const key = `trae:${data.sessionId}`;
        if (pending.delete(key)) {
          changed = true;
          log(`[trae] 收尾 ${win} session=${data.sessionId} stopType=${data.stopType || '?'}`);
        }
        continue;
      }
      if (line.indexOf(RESUME_PLAN_MARK) >= 0) {
        const data = jsonAfter(line, 0);
        if (data && data.sessionId) {
          const key = `trae:${data.sessionId}`;
          if (pending.delete(key)) {
            changed = true;
            log(`[trae] 已确认(新计划项) win=${win} session=${data.sessionId}`);
          }
        }
        continue;
      }
      if (line.indexOf(RESUME_STREAM_MARK) >= 0) {
        const match = /tailStatus:\s*([A-Za-z0-9_-]+)/.exec(line);
        if (match && match[1]) {
          const key = `trae:${match[1]}`;
          if (pending.delete(key)) {
            changed = true;
            log(`[trae] 已确认(新一轮) win=${win} session=${match[1]}`);
          }
        }
      }
    }
    return changed;
  }

  function scanOnce() {
    const root = findTraeLogRoot(roots);
    if (!root) return;
    const run = latestRunDir(root);
    if (!run) return;
    if (run !== runDir) resetForRun(run);
    let changed = false;
    let windows = [];
    try {
      windows = fs.readdirSync(run).filter((name) => /^window\d+$/.test(name));
    } catch {
      return;
    }
    for (const win of windows) {
      const file = path.join(run, win, 'renderer.log');
      if (processFile(file, win)) changed = true;
    }
    const now = Date.now();
    for (const [key, item] of pending) {
      if (now - item.ts > maxAgeMs) {
        pending.delete(key);
        changed = true;
        log(`[trae] 过期 ${key}`);
      }
    }
    const list = Array.from(pending.values()).sort((a, b) => a.ts - b.ts);
    const keys = list.map((item) => item.key).join('|');
    if (keys !== lastKeys || changed) {
      lastKeys = keys;
      if (typeof opts.onChange === 'function') {
        try {
          opts.onChange(list);
        } catch (err) {
          log(`[trae] onChange 出错 ${err && err.message}`);
        }
      }
    }
  }

  return {
    start() {
      if (timer || stopped) return;
      scanOnce();
      timer = setInterval(scanOnce, intervalMs);
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    scanOnce,
    getRoot() {
      return findTraeLogRoot(roots);
    },
    getRunDir() {
      return runDir;
    },
  };
}

module.exports = {
  createTraeNotifyWatcher,
  findTraeLogRoot,
  latestRunDir,
  extractProject,
  parseTimestamp,
  WAIT_MARK,
  STOP_MARK,
  RESUME_PLAN_MARK,
  RESUME_STREAM_MARK,
};