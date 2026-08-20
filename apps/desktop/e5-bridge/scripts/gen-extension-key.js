/**
 * 生成 Chrome MV3 扩展固定 key（稳定扩展 ID）。
 * - 生成 RSA-2048 密钥对
 * - 输出 SPKI DER base64（写入 manifest 的 "key" 字段）
 * - 私钥 PEM 保存到 keys/ 目录（本地保管，用于将来签名/重新分发）
 * 用法：node scripts/gen-extension-key.js
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const keysDir = path.join(root, 'keys');
fs.mkdirSync(keysDir, { recursive: true });

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const keyB64 = publicKey.toString('base64'); // 无 PEM 头尾的裸 base64

// 私钥保存（0600 权限）
const pemPath = path.join(keysDir, 'extension-private-key.pem');
fs.writeFileSync(pemPath, privateKey, { mode: 0o600 });

// 计算扩展 ID（Chromium id_util.cc：SHA-256(DER key)，取前 16 字节，每字节高/低 nibble → 'a'-'p'，共 32 字符）
const sha256 = crypto.createHash('sha256').update(publicKey).digest();
const POSSIBLE = 'abcdefghijklmnop'; // 16 chars
let extId = '';
for (let i = 0; i < 16; i++) {
  extId += POSSIBLE[sha256[i] >> 4];
  extId += POSSIBLE[sha256[i] & 0x0F];
}

console.log('MANIFEST_KEY=' + keyB64);
console.log('EXTENSION_ID=' + extId);
console.log('PRIVATE_KEY_SAVED=' + pemPath);
