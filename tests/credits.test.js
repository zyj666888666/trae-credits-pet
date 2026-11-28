'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalizeUsage, findExpiringPacks, daysLeft } = require('../src/core/credits');

const NOW = Date.UTC(2026, 10, 25, 12, 0, 0); // 2026-11-25 12:00 UTC
const day = 86400000;
const sec = (ms) => Math.floor(ms / 1000);

function pack(overrides = {}) {
  return {
    display_desc: '每月登录赠送',
    group_name: '每月登录积分',
    quota: { credits_limit: 500 },
    usage: { credits_amount: 100 },
    expire_time: sec(NOW + 10 * day),
    entitlement_base_info: { entitlement_id: 'p1' },
    ...overrides,
  };
}

test('整理总量、已用、剩余与批次', () => {
  const raw = {
    total_balance: 800.5,
    usage_summary: { total_amount: 1000, consumed_amount: 199.5 },
    is_credits_billing: true,
    user_entitlement_pack_list: [
      pack(),
      pack({ entitlement_base_info: { entitlement_id: 'p2' }, quota: { credits_limit: 300 }, usage: {}, display_desc: '大学生奖励' }),
    ],
  };
  const state = normalizeUsage(raw, NOW);
  assert.equal(state.total, 1000);
  assert.equal(state.used, 199.5);
  assert.equal(state.remaining, 800.5);
  assert.equal(state.isCreditsBilling, true);
  assert.equal(state.packs.length, 2);
  const first = state.packs[0];
  assert.equal(first.remaining, 400);
  assert.equal(first.used, 100);
  assert.equal(first.expireAt, sec(NOW + 10 * day) * 1000);
});

test('过滤已过期和已用完的批次', () => {
  const raw = {
    total_balance: 10,
    usage_summary: { total_amount: 300, consumed_amount: 290 },
    user_entitlement_pack_list: [
      pack({ entitlement_base_info: { entitlement_id: 'expired' }, expire_time: sec(NOW - day) }),
      pack({ entitlement_base_info: { entitlement_id: 'spent' }, quota: { credits_limit: 100 }, usage: { credits_amount: 100 } }),
      pack({ entitlement_base_info: { entitlement_id: 'alive' } }),
    ],
  };
  const state = normalizeUsage(raw, NOW);
  assert.deepEqual(state.packs.map((p) => p.id), ['alive']);
});

test('按过期时间从近到远排序，无限额度排最后', () => {
  const raw = {
    total_balance: 100,
    usage_summary: { total_amount: 100, consumed_amount: 0 },
    user_entitlement_pack_list: [
      pack({ entitlement_base_info: { entitlement_id: 'far' }, expire_time: sec(NOW + 30 * day) }),
      pack({ entitlement_base_info: { entitlement_id: 'near' }, expire_time: sec(NOW + 2 * day) }),
      pack({ entitlement_base_info: { entitlement_id: 'inf' }, quota: { credits_limit: -1 }, usage: {} }),
    ],
  };
  const state = normalizeUsage(raw, NOW);
  assert.deepEqual(state.packs.map((p) => p.id), ['near', 'far', 'inf']);
  assert.equal(state.packs[2].unlimited, true);
  assert.equal(state.packs[2].remaining, null);
});

test('空响应不崩', () => {
  assert.equal(normalizeUsage(null, NOW), null);
  const state = normalizeUsage({}, NOW);
  assert.equal(state.packs.length, 0);
  assert.equal(state.total, 0);
});

test('快过期批次与剩余天数', () => {
  const state = normalizeUsage({
    total_balance: 300,
    usage_summary: { total_amount: 300, consumed_amount: 0 },
    user_entitlement_pack_list: [
      pack({ entitlement_base_info: { entitlement_id: 'soon' }, expire_time: sec(NOW + 1.2 * day) }),
      pack({ entitlement_base_info: { entitlement_id: 'later' }, expire_time: sec(NOW + 20 * day) }),
    ],
  }, NOW);
  const soon = findExpiringPacks(state.packs, NOW, 3);
  assert.deepEqual(soon.map((p) => p.id), ['soon']);
  assert.equal(daysLeft(soon[0].expireAt, NOW), 2);
  assert.equal(daysLeft(0, NOW), null);
});
