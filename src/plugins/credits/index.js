'use strict';
/**
 * 积分功能模块。
 * refresh 抓数据，bubble 决定桌宠冒什么话，panel 提供详情面板要的数据。
 */
const { readTraeAuth, readCurrentSessionId } = require('../../core/auth');
const { fetchUsage, fetchCheckin } = require('../../core/api');
const { normalizeUsage, findExpiringPacks, daysLeft } = require('../../core/credits');
const { applySample } = require('../../core/session');

let sessionState = null;

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function formatNumber(value) {
  if (value === null || value === undefined) return '不限';
  const n = round2(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}
async function refresh(ctx = {}) {
  const auth = readTraeAuth();
  if (!auth.ok) {
    return { ok: false, reason: auth.reason, message: auth.message || '读不到登录信息，请打开一次 Trae' };
  }

  const usage = await fetchUsage(auth.token);
  if (!usage.ok) {
    return {
      ok: false,
      reason: usage.reason,
      message: usage.reason === 'http' ? `积分接口返回 ${usage.status}` : '积分接口暂时连不上',
    };
  }

  const now = Date.now();
  const state = normalizeUsage(usage.data, now);
  if (!state) return { ok: false, reason: 'empty', message: '积分数据是空的' };

  const sessionId = readCurrentSessionId(auth.userId);
  sessionState = applySample(sessionState, { sessionId, consumed: state.used, at: now });

  let checkin = null;
  const checked = await fetchCheckin(auth.token);
  if (checked.ok && checked.data && typeof checked.data === 'object') {
    checkin = {
      enabled: checked.data.enable === true,
      checkedIn: checked.data.checked_in === true,
      credits: Number(checked.data.credits) || 0,
    };
  }

  const expiring = findExpiringPacks(state.packs, now, ctx.expireWarnDays || 3).map((pack) => ({
    ...pack,
    daysLeft: daysLeft(pack.expireAt, now),
  }));

  return {
    ok: true,
    account: { userId: auth.userId, name: auth.username || '' },
    total: state.total,
    used: state.used,
    remaining: state.remaining,
    isCreditsBilling: state.isCreditsBilling,
    packs: state.packs,
    expiring,
    checkin,
    updatedAt: now,
    session: {
      id: sessionState.sessionId,
      usedInSession: round2(sessionState.usedInSession),
      startedAt: sessionState.startedAt,
    },
  };
}
const DEFAULT_FIELDS = { remaining: true, today: true, session: true, project: true, expiring: false };

function bubble(state, ctx) {
  const fields = { ...DEFAULT_FIELDS, ...((ctx && ctx.fields) || {}) };
  const on = (key) => fields[key] !== false;
  if (!state || !state.ok) {
    const lines = [state && state.message ? state.message : '暂时拿不到积分'];
    if (state && state.stale) lines.push('显示的是上一次的数据');
    return { lines, expiring: [], mood: 'sleepy', head: null };
  }

  const lines = [];
  let head = null;
  const todayUsed = state.daily && Number(state.daily.today) > 0 ? Math.round(state.daily.today) : 0;

  // 大泡泡头部按用户勾选的显示内容来：默认「还剩 x 分」+「今日 x 分」
  if (on('remaining')) {
    head = {
      title: '还剩',
      value: formatNumber(state.remaining),
      unit: '分',
      sub: on('today') && todayUsed ? `今日 ${todayUsed} 分` : '',
      badge: null,
    };
  } else if (on('today') && todayUsed) {
    head = { title: '今日用了', value: String(todayUsed), unit: '分', sub: '', badge: null };
  } else if (on('session') && state.session && state.session.id) {
    head = { title: '这次对话', value: formatNumber(state.session.usedInSession), unit: '分', sub: '', badge: null };
  }

  // 下面这一行放「这次对话 / 这个文件夹」，都关掉就不显示
  const meta = [];
  if (on('session') && state.session && state.session.id && (!head || head.title !== '这次对话')) {
    meta.push(`这次对话 ${Math.round(state.session.usedInSession)} 分`);
  }
  if (on('project') && state.project && state.project.path) {
    meta.push(`这个文件夹 ${Math.round(state.project.used)} 分`);
  }
  if (meta.length) lines.push(meta.join(' · '));

  // 「最近到期」勾上才加这一行（取最快过期的那一个）
  if (on('expiring') && Array.isArray(state.expiring) && state.expiring.length) {
    const pack = state.expiring[0];
    const rawName = String(pack.name || pack.label || pack.title || '积分包');
    const name = rawName.length > 8 ? `${rawName.slice(0, 8)}…` : rawName;
    const days = pack.daysLeft === undefined ? daysLeft(pack.expireAt, Date.now()) : pack.daysLeft;
    lines.push(`最近到期 ${name} · ${days} 天`);
  }

  // 全关掉也不至于空着：至少给个剩余积分
  if (!head) head = { title: '还剩', value: formatNumber(state.remaining), unit: '分', sub: '', badge: null };

  let mood = 'normal';
  if (state.expiring && state.expiring.length) mood = 'worried';
  else if (state.remaining <= 0) mood = 'sleepy';
  else if (state.remaining > 500) mood = 'happy';

  return { lines, expiring: [], mood, account: state.account || null, head };
}

module.exports = {
  id: 'credits',
  name: '积分',
  refresh,
  bubble,
  panel(state) {
    return state;
  },
};