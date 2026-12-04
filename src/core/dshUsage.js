'use strict';
/**
 * 读取 DSH 鲸鱼挂件的 DeepSeek 用量账本（只读，不改动挂件本身）。
 * 账本里已有：余额、今日已用、每日历史、逐轮明细。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DAY = 86400000;

function ledgerCandidates() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh-beta');
  const list = [path.join(home, '.dshw-usage.json')];
  for (const profile of ['web', 'desktop', 'cli']) {
    list.push(path.join(home, 'profiles', profile, '.dshw-usage.json'));
  }
  return list;
}

function sleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // 同步睡不了就算了，直接重试
  }
}

function readJsonFile(file) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const mtime = fs.statSync(file).mtimeMs;
      return { json: JSON.parse(text), mtime, file };
    } catch (e) {
      // 挂件正在写文件时会短暂占用，稍等再试
      if (e && (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'ENOENT')) {
        sleep(20);
        continue;
      }
      return null;
    }
  }
  return null;
}

/** 取最新修改的那份账本；几处候选路径都找不到就返回 null */
function readNewestLedger(candidates) {
  const files = Array.isArray(candidates) && candidates.length ? candidates : ledgerCandidates();
  let best = null;
  for (const file of files) {
    const got = readJsonFile(file);
    if (got && (!best || got.mtime > best.mtime)) best = got;
  }
  return best;
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function dateKey(ms) {
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function normalizeLedger(raw, mtime, now) {
  if (!raw || typeof raw !== 'object') return null;
  const stamp = Number(now) || Date.now();
  const history = raw.history && typeof raw.history === 'object' ? raw.history : {};
  const series = [];
  for (let i = 6; i >= 0; i -= 1) {
    const day = dateKey(stamp - i * DAY);
    series.push({ date: day, cost: round2(history[day] || 0) });
  }
  const events = Array.isArray(raw.events) ? raw.events : [];
  let lastEvent = null;
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const ts = Number(event.ts) || 0;
    if (!lastEvent || ts >= lastEvent.ts) {
      lastEvent = {
        ts,
        model: event.model ? String(event.model) : '',
        cost: round2(event.cost),
        tokens: Number(event.tokens) || 0,
      };
    }
  }
  const week = round2(series.reduce((sum, item) => sum + item.cost, 0));
  return {
    balance: round2(raw.lastBalance),
    today: round2(raw.todayUsage),
    week,
    series,
    lastEvent,
    updatedAt: Number(mtime) || stamp,
  };
}

function readLedger(now = Date.now(), candidates) {
  const best = readNewestLedger(candidates);
  if (!best) return null;
  return normalizeLedger(best.json, best.mtime, now);
}

/** 账本里的逐轮明细（鲸鱼挂件每轮结束追加一条，单位：元 / token） */
function readEvents(candidates) {
  const best = readNewestLedger(candidates);
  if (!best || !best.json || !Array.isArray(best.json.events)) return [];
  return best.json.events
    .filter((event) => event && typeof event === 'object')
    .map((event) => ({
      ts: Number(event.ts) || 0,
      model: event.model ? String(event.model) : '',
      cost: Number(event.cost) || 0,
      tokens: Number(event.tokens) || 0,
    }))
    .filter((event) => event.ts > 0)
    .sort((a, b) => a.ts - b.ts);
}

/**
 * 把 sinceTs 之后的新事件聚合成「这一轮」：
 * 同一轮里不同模型会写多条同 ts 事件，这里直接求和；
 * minTs 用来挡住账本里很久以前的老事件（比如桌宠刚启动读到了旧账）。
 */
function aggregateRoundEvents(events, sinceTs, minTs) {
  const list = Array.isArray(events) ? events : [];
  const floor = Number.isFinite(Number(minTs)) ? Number(minTs) : 0;
  const since = Number(sinceTs) || 0;
  let cost = 0;
  let tokens = 0;
  let count = 0;
  let maxTs = 0;
  const models = [];
  for (const event of list) {
    if (!event) continue;
    const ts = Number(event.ts) || 0;
    if (ts <= since || ts < floor) continue;
    cost += Number(event.cost) || 0;
    tokens += Number(event.tokens) || 0;
    count += 1;
    if (ts > maxTs) maxTs = ts;
    const model = event.model ? String(event.model) : '';
    if (model && models.indexOf(model) === -1) models.push(model);
  }
  if (!count) return null;
  return { count, cost, tokens, models, maxTs };
}

function fmtMin(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 下一个价格切换的时间点（毫秒）和切到哪个价：气泡上的倒计时用 */
function nextSwitchAt(now = Date.now()) {
  const d = new Date(now);
  const day = d.getDay();
  const at = (offset, hour) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, hour, 0, 0, 0).getTime();
  const nextWorkdayMorning = () => {
    for (let offset = 1; offset <= 8; offset += 1) {
      const probe = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, 9, 0, 0, 0);
      const wd = probe.getDay();
      if (wd !== 0 && wd !== 6) return probe.getTime();
    }
    return at(1, 9);
  };
  if (day === 0 || day === 6) return { nextAt: nextWorkdayMorning(), nextPeak: true };
  const minutes = d.getHours() * 60 + d.getMinutes();
  if (minutes >= 9 * 60 && minutes < 12 * 60) return { nextAt: at(0, 12), nextPeak: false };
  if (minutes >= 14 * 60 && minutes < 18 * 60) return { nextAt: at(0, 18), nextPeak: false };
  if (minutes < 9 * 60) return { nextAt: at(0, 9), nextPeak: true };
  if (minutes < 14 * 60) return { nextAt: at(0, 14), nextPeak: true };
  return { nextAt: nextWorkdayMorning(), nextPeak: true };
}

/** DeepSeek 峰谷价：工作日 9:00-12:00、14:00-18:00 高峰，其余时段和周末谷价。 */
function peakInfo(now = Date.now()) {
  const d = new Date(now);
  const day = d.getDay();
  const switchInfo = nextSwitchAt(now);
  const base = { nextAt: switchInfo.nextAt, nextLabel: switchInfo.nextPeak ? '高峰' : '谷价' };
  if (day === 0 || day === 6) return { peak: false, label: '谷价', hint: '周末全天谷价', ...base };
  const minutes = d.getHours() * 60 + d.getMinutes();
  const inPeak = (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
  if (inPeak) {
    const end = minutes < 12 * 60 ? 12 * 60 : 18 * 60;
    return { peak: true, label: '高峰', hint: `${fmtMin(end)} 后转谷价`, ...base };
  }
  if (minutes < 9 * 60) return { peak: false, label: '谷价', hint: `${fmtMin(9 * 60)} 后转高峰`, ...base };
  if (minutes < 14 * 60) return { peak: false, label: '谷价', hint: `${fmtMin(14 * 60)} 后转高峰`, ...base };
  return { peak: false, label: '谷价', hint: '明早 9:00 后转高峰', ...base };
}

module.exports = {
  readLedger,
  readEvents,
  aggregateRoundEvents,
  normalizeLedger,
  peakInfo,
  nextSwitchAt,
  ledgerCandidates,
  dateKey,
};
