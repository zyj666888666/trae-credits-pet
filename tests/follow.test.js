'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { nextVisibility } = require('../src/core/follow');

test('第一次采样只记录，不做动作', () => {
  const r = nextVisibility({ traeVisible: true, petShown: true, userHidden: false, prevTraeVisible: null });
  assert.equal(r.show, false);
  assert.equal(r.hide, false);
});

test('Trae 收起时桌宠跟着收起', () => {
  const r = nextVisibility({ traeVisible: false, petShown: true, userHidden: false, prevTraeVisible: true });
  assert.equal(r.hide, true);
  assert.equal(r.show, false);
});

test('Trae 开着、桌宠没被手动隐藏时自动出现', () => {
  const r = nextVisibility({ traeVisible: true, petShown: false, userHidden: false, prevTraeVisible: true });
  assert.equal(r.show, true);
});

test('用户手动隐藏后，Trae 一直开着就不打扰', () => {
  const r = nextVisibility({ traeVisible: true, petShown: false, userHidden: true, prevTraeVisible: true });
  assert.equal(r.show, false);
  assert.equal(r.userHidden, true);
});

test('手动隐藏后，Trae 重新从收起变展开时才出来', () => {
  const r = nextVisibility({ traeVisible: true, petShown: false, userHidden: true, prevTraeVisible: false });
  assert.equal(r.show, true);
  assert.equal(r.userHidden, false);
});

test('Trae 收起时不动手隐藏标记', () => {
  const r = nextVisibility({ traeVisible: false, petShown: false, userHidden: true, prevTraeVisible: true });
  assert.equal(r.hide, false);
  assert.equal(r.userHidden, true);
});
