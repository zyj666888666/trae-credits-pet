'use strict';
/**
 * 读取 Trae 本地登录信息。
 * Trae 把用户信息用固定密钥表做了 AES-128-CBC 混淆存在 storage.json 里，
 * 这里按客户端的算法解回来，只读，不改任何文件。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// 与 Trae 客户端 out-build/vs/base/common/byteCrypto.js 中的密钥表一致
const OPE = Buffer.from([82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37]);
const APE = Buffer.from([31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125]);

const MASK = Buffer.alloc(64);
for (let i = 0; i < 64; i++) MASK[i] = OPE[i] ^ APE[i];

const HEADER = [116, 99, 5, 16, 0, 0];
const D0 = 6;   // 头部长度
const R4 = 32;  // 内嵌密钥长度
const GP = 64;  // 校验摘要长度
const AES128 = 16;
const IV_LEN = 16;

/** 解开一段被 Trae 混淆的 base64 文本 */
function decryptUserInfo(b64) {
  const buf = Buffer.from(String(b64), 'base64');
  if (buf.length < D0 + R4 + 16) throw new Error('数据太短');
  for (let i = 0; i < D0; i++) {
    if (buf[i] !== HEADER[i]) throw new Error('未知的数据头');
  }
  const key = buf.slice(D0, D0 + R4);
  const cipherText = buf.slice(D0 + R4);
  const h1 = crypto.createHash('sha512').update(key).digest();
  const h2 = crypto.createHash('sha512').update(Buffer.concat([h1, MASK])).digest();
  const aesKey = h2.slice(0, AES128);
  const iv = h2.slice(AES128, AES128 + IV_LEN);
  const decipher = crypto.createDecipheriv('aes-128-cbc', aesKey, iv);
  const plain = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  if (plain.length < GP) throw new Error('数据不完整');
  const sum = crypto.createHash('sha512').update(plain.slice(GP)).digest();
  if (!sum.equals(plain.slice(0, GP))) throw new Error('校验不通过');
  return plain.slice(GP).toString('utf8');
}

/** Trae 的用户数据目录 */
function getTraeRoot() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Trae CN');
}

/**
 * 读取登录凭证。
 * @param {{root?: string}} [options]
 * @returns {{ok:true, token:string, userId:string, refreshToken:string, expiredAt:string} | {ok:false, reason:string, message?:string}}
 */
function readTraeAuth(options = {}) {
  const root = options.root || getTraeRoot();
  const file = path.join(root, 'User', 'globalStorage', 'storage.json');
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { ok: false, reason: 'storage_unreadable', message: '读不到 Trae 的登录信息，请先打开一次 Trae' };
  }
  let found = null;
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' || !key.startsWith('iCubeAuthInfo://')) continue;
    try {
      const info = JSON.parse(decryptUserInfo(value));
      if (info && typeof info.token === 'string' && info.token) found = info;
    } catch {
      // 不是用户信息的那几条键会解失败，跳过即可
    }
  }
  if (!found) return { ok: false, reason: 'no_token', message: '没找到有效的登录凭证，请先打开一次 Trae' };
  return {
    ok: true,
    token: found.token,
    userId: String(found.userId || ''),
    username: (found.account && found.account.username) || '',
    refreshToken: found.refreshToken || '',
    expiredAt: found.expiredAt || (found.expiredAt === 0 ? '' : ''),
  };
}

/**
 * 从 Trae 的状态库里读出当前打开的会话 id。
 * 状态库是 SQLite 文件，这里直接做文本扫描，避免引入数据库依赖。
 * @param {string} userId
 * @param {{root?: string}} [options]
 * @returns {string|null}
 */
function readCurrentSessionId(userId, options = {}) {
  if (!userId) return null;
  const root = options.root || getTraeRoot();
  const dbFile = path.join(root, 'User', 'globalStorage', 'state.vscdb');
  const key = `runtime-window.location:${userId}`;

  // Trae 的状态库是 SQLite，直接用只读连接精确取当前会话
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(key);
      if (row && row.value) {
        const info = JSON.parse(row.value);
        if (info && typeof info.sessionId === 'string' && info.sessionId) return info.sessionId;
      }
    } finally {
      db.close();
    }
  } catch {
    // 数据库被占用或运行环境不支持时，退化为拿不到会话标识
  }
  return null;
}

module.exports = { decryptUserInfo, readTraeAuth, readCurrentSessionId, getTraeRoot };
