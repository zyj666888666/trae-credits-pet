'use strict';
/** 把接口原始响应整理成桌宠要用的格式。纯函数，方便测试。 */

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * @param {object} raw ide_user_ent_usage 的返回
 * @param {number} nowMs 当前毫秒时间戳
 */
function normalizeUsage(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const summary = raw.usage_summary || {};
  const list = Array.isArray(raw.user_entitlement_pack_list) ? raw.user_entitlement_pack_list : [];
  const packs = [];

  for (const pack of list) {
    if (!pack || typeof pack !== 'object') continue;
    const quota = pack.quota || (pack.entitlement_base_info && pack.entitlement_base_info.quota) || {};
    const limitRaw = toNumber(quota.credits_limit, 0);
    const unlimited = limitRaw === -1;
    const limit = unlimited ? null : Math.max(0, limitRaw);
    const used = Math.max(0, toNumber(pack.usage && pack.usage.credits_amount, 0));
    const remaining = unlimited ? null : Math.max(0, limit - used);
    const expireAt = toNumber(pack.expire_time, 0) * 1000;
    const expired = expireAt > 0 && expireAt <= nowMs;
    const name = pack.display_desc || pack.group_name || '积分包';

    if (expired) continue;
    if (!unlimited && remaining <= 0) continue;

    packs.push({
      id: (pack.entitlement_base_info && pack.entitlement_base_info.entitlement_id) || pack.source_id || name,
      name,
      group: pack.group_name || '',
      limit,
      used,
      remaining,
      unlimited,
      expireAt,
    });
  }

  packs.sort((a, b) => {
    if (a.unlimited !== b.unlimited) return a.unlimited ? 1 : -1;
    if (a.expireAt === 0) return 1;
    if (b.expireAt === 0) return -1;
    return a.expireAt - b.expireAt;
  });

  return {
    total: toNumber(summary.total_amount, 0),
    used: toNumber(summary.consumed_amount, 0),
    remaining: toNumber(raw.total_balance, 0),
    isCreditsBilling: raw.is_credits_billing === true,
    packs,
    updatedAt: nowMs,
  };
}

/** 找出快过期的批次（默认 3 天内） */
function findExpiringPacks(packs, nowMs, withinDays = 3) {
  const deadline = nowMs + withinDays * 86400000;
  return (packs || []).filter((p) => p.expireAt > 0 && p.expireAt <= deadline && (p.unlimited || p.remaining > 0));
}

/** 距离过期的天数，向上取整；无过期时间返回 null */
function daysLeft(expireAt, nowMs) {
  if (!expireAt) return null;
  return Math.max(0, Math.ceil((expireAt - nowMs) / 86400000));
}

module.exports = { normalizeUsage, findExpiringPacks, daysLeft, toNumber };
