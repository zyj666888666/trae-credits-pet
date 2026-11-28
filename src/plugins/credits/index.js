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

function bubble(state) {
  if (!state || !state.ok) {
    const lines = [state && state.message ? state.message : '暂时拿不到积分'];
    if (state && state.stale) lines.push('显示的是上一次的数据');
    return { lines, expiring: [], mood: 'sleepy' };
  }

  const lines = [`还剩 ${formatNumber(state.remaining)} 分`];
  if (state.daily && state.daily.today > 0) {
    lines.push(`今日用了 ${Math.round(state.daily.today)} 分`);
  }
  const meta = [];
  if (state.session && state.session.id) meta.push(`这次对话 ${Math.round(state.session.usedInSession)} 分`);
  if (state.project && state.project.path) meta.push(`这个文件夹 ${Math.round(state.project.used)} 分`);
  if (meta.length) lines.push(meta.join(' · '));

  const now = Date.now();
  const expiring = (state.packs || []).slice(0, 3).map((pack) => ({
    name: pack.name,
    amount: pack.remaining,
    expireAt: pack.expireAt,
    days: daysLeft(pack.expireAt, now),
    urgent: pack.expireAt > 0 && pack.expireAt - now <= 3 * 86400000,
  }));

  let mood = 'normal';
  if (state.expiring && state.expiring.length) mood = 'worried';
  else if (state.remaining <= 0) mood = 'sleepy';
  else if (state.remaining > 500) mood = 'happy';

  return { lines, expiring, mood };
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
