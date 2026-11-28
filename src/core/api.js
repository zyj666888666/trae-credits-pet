'use strict';
/** 调用 Trae 的积分接口，全部为只读查询。 */
const BASE = 'https://api.trae.cn';
const TIMEOUT = 20000;

async function postJson(pathname, token, body) {
  try {
    const resp = await fetch(BASE + pathname, {
      method: 'POST',
      headers: {
        Authorization: `Cloud-IDE-JWT ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!resp.ok) return { ok: false, reason: 'http', status: resp.status, data };
    if (data && typeof data.code === 'number' && data.code !== 0) {
      return { ok: false, reason: 'business', code: data.code, message: data.message, data };
    }
    return { ok: true, data };
  } catch (e) {
    const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return { ok: false, reason: timeout ? 'timeout' : 'network', message: e && e.message };
  }
}

/** 积分总览 + 批次明细 */
function fetchUsage(token) {
  return postJson('/trae/api/v2/pay/ide_user_ent_usage', token, { require_usage: true, req_source: 1 });
}

/** 签到状态（只展示，不签到） */
function fetchCheckin(token) {
  return postJson('/trae/api/v2/ug/checkin_credits/status', token, { req_source: 1 });
}

module.exports = { fetchUsage, fetchCheckin };
