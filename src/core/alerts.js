'use strict';
/**
 * 提醒中心：今日预算、余额/积分过低、峰谷切换、点桌宠随机台词。
 * 这里只做纯计算，主进程负责把结果变成气泡和音效，方便单测。
 */
const { peakInfo } = require('./dshUsage');

const PEAK_PRE_MS = 10 * 60 * 1000; // 转价前 10 分钟先提醒

const QUIPS = {
  dsh: [
    '摸鱼中，别戳啦',
    '我在帮你数钱呢',
    '这轮又花了点钱钱',
    '余额还够，放心用',
    '喘口气，喝口水',
    '别急，慢慢来',
    '今天也辛苦啦',
    '戳一下，我就看你一眼',
    '账本在动，我就盯着',
    '省着点花，我心疼',
  ],
  trae: [
    '积分还够用，别慌',
    '摸鱼中，别戳啦',
    '今天跑了多少了？',
    '歇会儿吧，眼睛要坏了',
    '我在帮你盯着积分包过期',
    '别把积分浪费在摸鱼上',
    '嗯？又戳我',
    '坐直了，腰要断了',
  ],
};

function money(value) {
  return `¥${(Math.round((Number(value) || 0) * 100) / 100).toFixed(2)}`;
}

function fmtInt(value) {
  return String(Math.round(Number(value) || 0));
}

function dayKeyOf(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** 从列表里随机挑一句，尽量别和上一句一样 */
function pick(list, last) {
  if (!Array.isArray(list) || !list.length) return '';
  if (list.length === 1) return list[0];
  for (let i = 0; i < 12; i += 1) {
    const text = list[Math.floor(Math.random() * list.length)];
    if (text !== last) return text;
  }
  return list[0];
}

function pickQuip(mode, lastText) {
  return pick(mode === 'dsh' ? QUIPS.dsh : QUIPS.trae, lastText);
}

/** 今日预算：DSH 按金额（元），Trae 按积分（分） */
function budgetAlerts(ctx, day, alerts) {
  const { mode, settings } = ctx;
  if (settings.budgetOn === false) return;
  if (mode === 'dsh') {
    const budget = Number(settings.budgetDsh) || 0;
    const today = Number(ctx.dsh && ctx.dsh.ok ? ctx.dsh.today : 0);
    if (budget > 0 && today >= budget) {
      alerts.push({
        key: `budget:dsh:${day}`,
        kind: 'budget',
        sound: 'alertWarn',
        lines: [pick([
          `老大，今天花销已经超过 ${money(budget)} 啦，再花要变成穷光蛋啦…`,
          `今日已用 ${money(today)}，超过预算 ${money(budget)} 了，收着点嗷`,
          `预算 ${money(budget)} 今天已经用完（现在 ${money(today)}），省着点花`,
        ])],
      });
    }
    return;
  }
  const budget = Number(settings.budgetTrae) || 0;
  const today = Number(ctx.trae && ctx.trae.ok && ctx.trae.daily ? ctx.trae.daily.today : 0);
  if (budget > 0 && today >= budget) {
    alerts.push({
      key: `budget:trae:${day}`,
      kind: 'budget',
      sound: 'alertWarn',
      lines: [pick([
        `老大，今天已经用掉 ${fmtInt(today)} 分啦，超过预算 ${fmtInt(budget)} 分咯…`,
        `今日用了 ${fmtInt(today)} 分，预算 ${fmtInt(budget)} 分已超，悠着点`,
      ])],
    });
  }
}

/** 余额 / 积分过低，顺带提醒积分包快过期 */
function lowAlerts(ctx, day, alerts) {
  const { mode, settings } = ctx;
  if (settings.lowAlertOn === false) return;
  if (mode === 'dsh') {
    const line = Number(settings.lowBalanceDsh) || 0;
    const balance = Number(ctx.dsh && ctx.dsh.ok ? ctx.dsh.balance : NaN);
    if (line > 0 && Number.isFinite(balance) && balance < line) {
      alerts.push({
        key: `low:dsh:${day}`,
        kind: 'low',
        sound: 'alertWarn',
        lines: [pick([
          `余额只剩 ${money(balance)} 了，记得充点`,
          `DSH 余额 ${money(balance)}，低于 ${money(line)} 的预警线啦`,
        ])],
      });
    }
    return;
  }
  const trae = ctx.trae;
  if (!trae || !trae.ok) return;
  const line = Number(settings.lowBalance) || 0;
  const remaining = Number(trae.remaining);
  if (line > 0 && Number.isFinite(remaining) && remaining < line) {
    alerts.push({
      key: `low:trae:${day}`,
      kind: 'low',
      sound: 'alertWarn',
      lines: [pick([
        `积分只剩 ${fmtInt(remaining)} 分了，低于预警线 ${fmtInt(line)} 分`,
        `快没积分了：还剩 ${fmtInt(remaining)} 分（预警线 ${fmtInt(line)} 分）`,
      ])],
    });
    return;
  }
  const expiring = Array.isArray(trae.expiring) ? trae.expiring : [];
  if (expiring.length) {
    const days = Number(expiring[0].daysLeft);
    alerts.push({
      key: `expiring:trae:${day}`,
      kind: 'low',
      sound: 'alertWarn',
      lines: [Number.isFinite(days)
        ? `有 ${expiring.length} 个积分包快过期了，最近的一个 ${days} 天后到期`
        : `有 ${expiring.length} 个积分包快过期了，记得用`],
    });
  }
}

/** 峰谷：转价前 10 分钟提醒一次；价格真的切换的那一刻再提醒一次 */
function peakAlerts(ctx, day, alerts) {
  const { mode, settings, now } = ctx;
  if (mode !== 'dsh') return null;
  const info = peakInfo(now);
  if (settings.peakNotifyOn !== false) {
    const delta = Number(info.nextAt) - now;
    if (Number.isFinite(delta) && delta > 0 && delta <= PEAK_PRE_MS) {
      const minutes = Math.max(1, Math.ceil(delta / 60000));
      alerts.push({
        key: `peakPre:${day}:${info.nextAt}`,
        kind: 'peak',
        sound: 'alertWarn',
        lines: [info.nextLabel === '高峰'
          ? `还有 ${minutes} 分钟转高峰，要跑大活儿先等等`
          : `${minutes} 分钟后转谷价，现在开跑更省`],
      });
    }
    const last = ctx.lastPeakLabel;
    if (last && last !== info.label) {
      alerts.push({
        key: `peakSwitch:${day}:${info.label}`,
        kind: 'peak',
        sound: 'alertWarn',
        lines: [info.label === '高峰'
          ? '已经进入高峰时段，省钱可以等等再跑'
          : '已经转谷价，可以开跑了'],
      });
    }
  }
  return info.label;
}

/**
 * 返回这一刻该弹的提醒（已经提醒过的不再返回）和当前峰谷标签。
 * ctx = { mode, now, dsh, trae, settings, sent, lastPeakLabel }
 */
function collectAlerts(ctx) {
  const now = Number(ctx.now) || Date.now();
  const day = dayKeyOf(now);
  const sent = ctx.sent && typeof ctx.sent === 'object' ? ctx.sent : {};
  const alerts = [];
  const view = { ...ctx, now };
  budgetAlerts(view, day, alerts);
  lowAlerts(view, day, alerts);
  const peakLabel = peakAlerts(view, day, alerts);
  return {
    alerts: alerts.filter((alert) => !sent[alert.key]),
    peakLabel,
    day,
  };
}

module.exports = {
  collectAlerts,
  pickQuip,
  dayKeyOf,
  money,
  PEAK_PRE_MS,
  QUIPS,
};
