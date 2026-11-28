'use strict';
/**
 * 决定桌宠该显示还是隐藏。
 * 规则：
 * - Trae 收起（托盘化/关掉）→ 桌宠跟着收起来
 * - Trae 重新展开的那一下 → 解除之前的手动隐藏，让桌宠出来
 * - 用户手动隐藏后，只要 Trae 一直开着，就不打扰
 * - 第一次采样只记录状态，不做动作
 */
function nextVisibility(input) {
  const traeVisible = input.traeVisible === true;
  const petShown = input.petShown === true;
  const prev = input.prevTraeVisible;
  let userHidden = input.userHidden === true;

  if (prev === null || prev === undefined) {
    return { show: false, hide: false, userHidden };
  }

  if (!traeVisible) {
    return { show: false, hide: petShown, userHidden };
  }

  // Trae 从收起变成展开，解除手动隐藏
  if (prev === false) userHidden = false;

  return { show: !petShown && !userHidden, hide: false, userHidden };
}

module.exports = { nextVisibility };
