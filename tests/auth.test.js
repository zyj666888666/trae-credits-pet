'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { decryptUserInfo } = require('../src/core/auth');

// 用与客户端相同的算法生成一段测试密文，验证解密逻辑闭环
const OPE = Buffer.from([82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37]);
const APE = Buffer.from([31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125]);
const MASK = Buffer.alloc(64);
for (let i = 0; i < 64; i++) MASK[i] = OPE[i] ^ APE[i];

function encryptForTest(text) {
  const key = crypto.randomBytes(32);
  const h1 = crypto.createHash('sha512').update(key).digest();
  const h2 = crypto.createHash('sha512').update(Buffer.concat([h1, MASK])).digest();
  const aesKey = h2.slice(0, 16);
  const iv = h2.slice(16, 32);
  const body = Buffer.from(text, 'utf8');
  const payload = Buffer.concat([crypto.createHash('sha512').update(body).digest(), body]);
  const cipher = crypto.createCipheriv('aes-128-cbc', aesKey, iv);
  const cipherText = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([Buffer.from([116, 99, 5, 16, 0, 0]), key, cipherText]).toString('base64');
}

test('能解出加密前的原文', () => {
  const text = JSON.stringify({ token: 'abc123', userId: '10086' });
  assert.equal(decryptUserInfo(encryptForTest(text)), text);
});

test('数据头不对时明确报错', () => {
  const raw = Buffer.from(encryptForTest('x'), 'base64');
  raw[0] = 1;
  assert.throws(() => decryptUserInfo(raw.toString('base64')), /未知的数据头/);
});

test('内容被改动时校验不通过', () => {
  const raw = Buffer.from(encryptForTest('{"a":1}'), 'base64');
  raw[raw.length - 1] ^= 0xff;
  assert.throws(() => decryptUserInfo(raw.toString('base64')));
});
