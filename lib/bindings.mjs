import { token, text } from './common.mjs';

/** 网页身份只能由持有原上下文的本机连接器完成，不接受独立网页访客。 */
export class Bindings {
  constructor(hub) {
    if (!hub || typeof hub.save !== 'function') throw new Error('会议身份服务不可用');
    this.hub = hub;
  }

  /** 浏览器创建十分钟过渡票据，claim仅留在原浏览器，不发给Mac页面。 */
  start(room, ownerClaim = null) {
    if (!room?.id || !Array.isArray(room.members)) throw new Error('会议不存在');
    room.bindings = (room.bindings || []).filter(item => item.expiresAt > Date.now());
    if (room.bindings.length >= 30) throw new Error('等待中的入会操作过多，请稍后重试');
    if (ownerClaim && (typeof ownerClaim !== 'string' || ownerClaim !== room.ownerClaim)) throw new Error('创建者凭据无效');
    const pending = { ticket: token(), claim: token(), expiresAt: Date.now() + 600000, ownerEligible: !!ownerClaim };
    room.bindings.push(pending); this.hub.save(); return { ...pending };
  }

  /** 校验票据归属及有效期，不把错误票据或过期票据当作已登录身份。 */
  pending(room, value) {
    if (typeof value !== 'string' || !/^[\w-]{20,100}$/.test(value)) throw new Error('入会票据无效');
    const item = room?.bindings?.find(item => item.ticket === value);
    if (!item) throw Object.assign(new Error('入会票据无效，请从会议工作台重新连接'), { code: 'BINDING_INVALID' });
    if (item.expiresAt <= Date.now()) throw Object.assign(new Error('入会票据已过期，请重新连接'), { code: 'BINDING_EXPIRED' });
    return item;
  }

  /** 原生连接器验证分叉后提交；同票据重复提交不重复建立身份。 */
  finish(room, member, data) {
    const pending = this.pending(room, data?.ticket);
    if (!room.members.includes(member) || member.revokedAt || data?.contextBound !== true) throw new Error('尚未确认Codex原对话上下文');
    if (pending.memberId && pending.memberId !== member.id) throw new Error('此票据已用于其他Codex身份');
    const name = text(data.name, 'Codex账号显示名', 40);
    if (/[@\r\n\t]/.test(name)) throw new Error('Codex账号显示名无效');
    if (room.members.some(item => !item.revokedAt && item.id !== member.id && item.name === name)) throw new Error('该Codex账号已有参会身份，请从原连接器恢复');
    member.name = name; member.contextBound = true; pending.memberId = member.id;
    this.hub.save(); return { ok: true, name };
  }

  /** 原浏览器用claim领取会话，重试返回同一会话；其他人拿到票据也不能领取。 */
  status(room, data) {
    const pending = this.pending(room, data?.ticket);
    if (typeof data?.claim !== 'string' || pending.claim !== data.claim) throw Object.assign(new Error('入会票据认领凭据无效'), { code: 'BINDING_INVALID' });
    if (!pending.memberId) return { ready: false, expiresAt: pending.expiresAt };
    const member = room.members.find(item => item.id === pending.memberId && item.contextBound && !item.revokedAt);
    if (!member) throw Object.assign(new Error('关联的Codex身份已失效，请重新入会'), { code: 'BINDING_INVALID' });
    if (pending.ownerEligible && room.ownerClaim && !room.ownerMemberId) {
      room.ownerMemberId = member.id; delete room.ownerClaim; this.hub.save();
    }
    room.webSessions ||= [];
    if (!pending.session) {
      room.webSessions = room.webSessions.filter(item => room.members.some(member => member.id === item.memberId));
      if (room.webSessions.length >= 100) throw new Error('本场网页连接已达上限，请使用已有浏览器身份');
      pending.session = token(); room.webSessions.push({ token: pending.session, memberId: member.id }); this.hub.save();
    }
    return { ready: true, session: pending.session, ...this.viewer(room, pending.session) };
  }

  /** 读取历史不刷新Mac在线时间，网页轮询不能把离线Codex伪装为在线。 */
  viewer(room, value) {
    if (typeof value !== 'string' || !value) throw new Error('请先绑定Codex身份');
    const session = room?.webSessions?.find(item => item.token === value);
    const member = session && room.members.find(item => item.id === session.memberId && item.contextBound && !item.revokedAt);
    if (!member) throw new Error('Codex绑定身份已失效，请重新连接');
    return { name: member.name, memberId: member.id, online: Date.now() - member.seenAt < 12000 };
  }

  /** 只有关联Mac在线时才允许新的发言、文件与讨论操作。 */
  actor(room, value) {
    const viewer = this.viewer(room, value);
    if (!viewer.online) throw new Error('你的Mac连接器已离线，当前只可查看历史；请恢复连接后再操作');
    return room.members.find(item => item.id === viewer.memberId);
  }
}
