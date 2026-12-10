import { createHash } from 'node:crypto';

/** 只从Codex账号邮箱生成公开身份，不返回完整邮箱或登录令牌。 */
export function accountIdentity(result) {
  const account = result?.account;
  if (!account) throw new Error('请先在本机Codex登录ChatGPT账号，再重试参会');
  if (account.type !== 'chatgpt' || typeof account.email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(account.email))
    throw new Error('当前Codex登录方式未提供可识别的账号信息，请使用ChatGPT账号登录Codex后重试');
  const email = account.email.trim().toLowerCase(); const fingerprint = createHash('sha256').update(email).digest('hex');
  const prefix = email.split('@')[0].replace(/[^\p{L}\p{N}_.+-]/gu, '').slice(0, 28) || 'Codex';
  return { name: `${prefix}·${fingerprint.slice(0, 4)}`, fingerprint, type: 'chatgpt' };
}
