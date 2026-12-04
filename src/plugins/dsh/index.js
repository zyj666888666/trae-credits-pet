'use strict';
/**
 * DSH 记账模块：数据来自鲸鱼挂件写的本地账本。
 * 只读，不碰挂件本身；读失败时先用上一份成功的数据顶着。
 */
const { readLedger, peakInfo } = require('../../core/dshUsage');

let lastOk = null;

function money(value) {
  return `¥${(Math.round((Number(value) || 0) * 100) / 100).toFixed(2)}`;
}

function tokensText(value) {
  const n = Number(value) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`;
  if (n >= 10000) return `${Math.round(n / 10000)} 万`;
  return String(n);
}

async function refresh() {
  const ledger = readLedger();
  if (!ledger) {
    if (lastOk) return { ...lastOk, stale: true };
    return { ok: false, reason: 'missing', message: '还没读到 DSH 的 DeepSeek 用量记录' };
  }
  const state = { ok: true, ...ledger, peak: peakInfo(), updatedAt: ledger.updatedAt };
  lastOk = state;
  return state;
}

const DEFAULT_FIELDS = { balance: true, today: true, lastRound: true, peak: true, week: false };

/**
 * 气泡显示哪些行，由右键菜单「显示内容 → DSH 记账」里勾选决定。
 * 默认：余额（大数字）+ 今日 + 峰谷徽标 + 上一轮一行；近 7 天默认关。
 */
function bubble(state, ctx) {
  const fields = { ...DEFAULT_FIELDS, ...((ctx && ctx.fields) || {}) };
  const on = (key) => fields[key] !== false;
  if (!state || !state.ok) {
    const lines = [state && state.message ? state.message : '暂时拿不到 DSH 用量'];
    if (state && state.stale) lines.push('显示的是上一次的数据');
    return { lines, expiring: [], mood: 'sleepy', mode: 'dsh', accountLabel: 'DSH · DeepSeek 记账', head: null };
  }

  const peak = state.peak || null;
  const badge = on('peak') && peak && peak.label
    ? {
      text: peak.label === '高峰' ? '峰' : '谷',
      tone: peak.peak ? 'peak' : 'valley',
      until: Number(peak.nextAt) || 0,
    }
    : null;
  const lastRoundLine = state.lastEvent
    ? `上一轮 ${money(state.lastEvent.cost)} · ${tokensText(state.lastEvent.tokens)} token`
    : null;

  // 大泡泡头部：勾了余额就用余额，否则用今日已用 / 上一轮顶上
  let head = null;
  if (on('balance')) {
    head = {
      title: 'DeepSeek 余额',
      value: money(state.balance),
      unit: '',
      sub: on('today') ? `今日 ${money(state.today)}` : '',
      badge,
    };
  } else if (on('today')) {
    head = { title: '今日已用', value: money(state.today), unit: '', sub: '', badge };
  } else if (on('lastRound') && state.lastEvent) {
    head = { title: '上一轮', value: money(state.lastEvent.cost), unit: '', sub: `${tokensText(state.lastEvent.tokens)} token`, badge: null };
  }

  const lines = [];
  if (on('lastRound') && lastRoundLine && (!head || head.title !== '上一轮')) lines.push(lastRoundLine);
  if (on('week') && Number.isFinite(Number(state.week))) lines.push(`近 7 天 ${money(state.week)}`);

  // 全关掉也不至于空着：至少给个余额
  if (!head) head = { title: 'DeepSeek 余额', value: money(state.balance), unit: '', sub: '', badge };

  let mood = 'normal';
  if (peak && peak.peak) mood = 'sleepy';
  else if (Number(state.balance) > 500) mood = 'happy';
  return { lines, expiring: [], mode: 'dsh', accountLabel: 'DSH · DeepSeek 记账', mood, head };
}

module.exports = { id: 'dsh', name: 'DSH 记账', refresh, bubble, panel(state) { return state; } };