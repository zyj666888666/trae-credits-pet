'use strict';
/**
 * 本次对话用量的跟踪。
 * Trae 的按会话用量接口对当前账号返回空，所以用「余额差值」的办法：
 * 记住进入这个会话时的已用积分，之后每次刷新做差，就是这次对话花掉的。
 */

/**
 * @param {null|{sessionId:string, baseConsumed:number, lastConsumed:number, startedAt:number, usedInSession:number}} prev
 * @param {{sessionId:string|null, consumed:number, at?:number}} sample
 */
function applySample(prev, sample) {
  const consumed = Math.max(0, Number(sample && sample.consumed) || 0);
  const at = (sample && sample.at) || Date.now();
  const sessionId = (sample && sample.sessionId) || '';

  if (!prev || prev.sessionId !== sessionId) {
    return {
      sessionId,
      baseConsumed: consumed,
      lastConsumed: consumed,
      startedAt: at,
      usedInSession: 0,
    };
  }

  return {
    ...prev,
    lastConsumed: consumed,
    usedInSession: Math.max(0, consumed - prev.baseConsumed),
  };
}

module.exports = { applySample };
