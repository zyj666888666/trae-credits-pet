'use strict';
/**
 * 输入活跃度判断。
 * 主进程用 powerMonitor.getSystemIdleTime() 拿到“系统空闲了多久”（整秒），
 * 连续采样就能看出刚才是不是一直在敲键盘或动鼠标：
 * 空闲时间迟迟不涨，说明输入很密。
 */
function createTypingWatcher(options = {}) {
  const sampleMs = options.sampleMs || 350;      // 采样间隔
  const windowMs = options.windowMs || 2400;     // 统计窗口
  const activeNeeded = options.activeNeeded || 5; // 窗口内几次活跃算高频
  const calmMs = options.calmMs || 3000;         // 停手多久算冷静

  let activeAt = [];
  let lastActiveAt = 0;
  let busy = false;

  return {
    /**
     * @param {number} idleSeconds 系统空闲秒数
     * @param {number} at 采样时间戳
     * @returns {boolean} 是否处于高频输入状态
     */
    feed(idleSeconds, at = Date.now()) {
      activeAt = activeAt.filter((t) => at - t <= windowMs);

      if (Number(idleSeconds) <= 1) {
        activeAt.push(at);
        lastActiveAt = at;
      }

      if (!busy) {
        if (activeAt.length >= activeNeeded) busy = true;
      } else if (at - lastActiveAt > calmMs) {
        busy = false;
        activeAt = [];
      }
      return busy;
    },

    isBusy() {
      return busy;
    },

    reset() {
      activeAt = [];
      lastActiveAt = 0;
      busy = false;
    },

    sampleMs,
  };
}

module.exports = { createTypingWatcher };
