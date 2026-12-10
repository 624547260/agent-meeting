import { token, text } from './common.mjs';
import { referenceIds } from './references.mjs';
import { mentions } from './mentions.mjs';
import { latestDocuments } from './file-context.mjs';
import { resolveFileReferences } from './file-references.mjs';

const ACTIVE = new Set(['running', 'summarizing']);

/** 有明确人工入口、调用预算和时限的顺序讨论状态机。 */
export class Discussions {
  constructor(hub) { this.hub = hub; }

  /** 判断是否处于自动运行中，不把AI消息或@当作开始信号。 */
  active(room) { return ACTIVE.has(room.discussion?.status); }

  /** 仅由人工操作创建一轮有界讨论；默认两轮加一次总结。 */
  start(room, requester, input, rounds = 2) {
    if (this.active(room)) throw new Error('已有自动讨论进行中，请先停止或等待结束');
    const topic = text(input?.topic, '讨论主题', 4000);
    const ids = input?.participantIds;
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 12 || new Set(ids).size !== ids.length)
      throw new Error('请选择2～12位不同的Codex参与讨论');
    const members = ids.map(id => this.hub.available(room, id));
    if (members.some(member => member.protocol < 6)) throw new Error('参与自动讨论的连接器都需要升级到0.11.0，确保文件引用版本和正文读取一致');
    const refs = referenceIds(room.messages, input.referenceIds || []);
    const files = resolveFileReferences(room.files || [], input.fileReferences || []);
    if (room.messages.length + ids.length * rounds + 3 > 1000) throw new Error('本场会议剩余记录空间不足，请新建会议');
    const discussion = { id: token(), topic, participantIds: [...ids], initiatorId: requester.id,
      rounds, maxTurns: ids.length * rounds + 1, targetTalks: ids.length * rounds,
      issued: 0, completed: 0, talkCompleted: 0, status: 'running', phase: 'discussion',
      startedAt: Date.now(), deadlineAt: Date.now() + 1200000, referenceIds: refs,
      mode: ids.length === 2 ? 'alternating' : 'selective', batch: 0, batchText: topic, batchTaskIds: [],
      replyIds: [], reason: '', lastAssessment: null, summaryMemberId: ids.at(-1), fileReferences: files };
    room.discussion = discussion;
    const message = this.hub.message(room, 'human', requester.name, `【开始讨论】${topic}\n${rounds}轮，最多${discussion.maxTurns}次模型调用（含判断与总结），20分钟内结束。`, refs, true);
    discussion.startMessageId = message.id;
    message.fileReferences = files;
    this.enqueue(room); this.hub.save(); return discussion;
  }

  /** 一批内可并发，整批完成后才推进；次数与硬时限优先。 */
  enqueue(room) {
    const current = room.discussion;
    if (!this.active(room)) return;
    if (Date.now() >= current.deadlineAt) return this.stop(room, '已达到20分钟总时限', 'timed_out');
    if (current.issued >= current.maxTurns) return this.stop(room, '已达到本轮调用上限');
    let members;
    try { members = this.targets(room).map(id => this.hub.available(room, id)); }
    catch (error) { return this.stop(room, error.message, 'failed'); }
    if (latestDocuments(room.files || []).length && members.some(member => member.protocol < 6))
      return this.stop(room, '后续回合需要读取文档正文，请相关成员升级到0.11.0连接器后再讨论一轮', 'blocked_files');
    if (!members.length) return this.stop(room, '没有可参与的成员');
    const summary = current.phase === 'summary';
    if (!summary && current.mode === 'selective') current.batch++;
    current.batchAnchorId = room.messages.at(-1)?.id; current.batchTaskIds = [];
    for (const member of members) this.enqueueMember(room, member);
    current.currentMemberId = members[0].id; current.currentMemberIds = members.map(member => member.id);
  }

  /** 两人交替；多人仅对本批明确点名强制回答，其他情况由各自判断。 */
  targets(room) {
    const current = room.discussion;
    if (current.phase === 'summary') return [current.summaryMemberId];
    if (current.mode !== 'selective') return [current.participantIds[current.talkCompleted % current.participantIds.length]];
    let called = [];
    try { called = mentions(current.batchText || '', room.members.filter(member => !member.revokedAt)); }
    catch { /* 无效点名不扩大参与名单，交由各成员判断明确相关性。 */ }
    current.batchCalled = called.filter(id => current.participantIds.includes(id));
    return current.batchCalled.length ? current.batchCalled : current.participantIds;
  }

  /** 所有并发任务固定到同一历史锚点，不读取同批迟早不一的回答。 */
  enqueueMember(room, member) {
    const current = room.discussion, summary = current.phase === 'summary';
    if (current.issued >= current.maxTurns - (summary ? 0 : 1)) throw new Error('讨论调用预算不足');
    const refs = [...new Set([...current.referenceIds, current.startMessageId, ...current.replyIds.slice(-2)])];
    const task = { id: token(), memberId: member.id,
      question: `${summary ? '请总结结论、依据、分歧和待核验项' : '请回应当前主题及本批最新问题'}：${current.batchText || current.topic}`,
      status: 'pending', createdAt: Date.now(), contextUntilId: current.batchAnchorId,
      referenceIds: refs, directFileReferences: current.fileReferences || [], files: [...(room.files || [])], discussion: { id: current.id, phase: current.phase,
        selective: !summary && current.mode === 'selective' && !current.batchCalled?.length,
        round: current.mode === 'selective' ? current.batch : Math.floor(current.talkCompleted / current.participantIds.length) + 1,
        rounds: current.rounds, turnNumber: current.issued + 1, maxTurns: current.maxTurns, deadlineAt: current.deadlineAt } };
    room.tasks.push(task); current.issued++; current.batchTaskIds.push(task.id); current.activeTaskId = task.id;
  }

  /** 不属于自身背景的判断也消耗一次调用，但不发布空白或无关消息。 */
  skip(room, task, body) {
    if (!task.discussion?.selective || body.error) return false;
    if (body.discussion?.shouldReply === true && typeof body.discussion.relevanceReason === 'string' && body.discussion.relevanceReason.trim()) return false;
    task.status = 'completed'; task.resultRecorded = true; task.context = [];
    this.complete(room, task, null, null, false); return true;
  }

  /** 收集同批结果；高自评也须等其他并发回答结束后再收敛。 */
  complete(room, task, message, assessment, failed) {
    const current = room.discussion;
    if (!current || task.discussion?.id !== current.id || !this.active(room)) return;
    current.completed++; if (message) current.replyIds.push(message.id);
    if (failed) return this.stop(room, '参与者本轮回答失败，自动讨论已停止', 'failed');
    if (Date.now() >= current.deadlineAt) return this.stop(room, '已达到总时限', 'timed_out');
    if (task.discussion.phase === 'summary') {
      current.status = 'completed'; current.finishedAt = Date.now(); current.activeTaskId = null; return;
    }
    current.talkCompleted++; this.assess(room, task, assessment);
    const batch = room.tasks.filter(item => current.batchTaskIds.includes(item.id));
    if (batch.some(item => ['pending', 'running'].includes(item.status))) return;
    this.advance(room, batch);
  }

  /** 只接受有效自评及原因，不把明确度当作事实正确概率。 */
  assess(room, task, assessment) {
    const clarity = assessment?.clarity;
    const reason = typeof assessment?.reason === 'string' ? assessment.reason.trim().slice(0, 500) : '';
    if (!Number.isInteger(clarity) || clarity < 0 || clarity > 100 || !reason) return;
    const name = room.members.find(item => item.id === task.memberId)?.name || '参与者';
    room.discussion.lastAssessment = { name, clarity, reason };
    if (clarity >= 90) room.discussion.reason = `${name}自评明确度${clarity}%：${reason}`;
  }

  /** 批次完成后纳入所有新发言；无人相关则不再循环请求相同问题。 */
  advance(room, batch) {
    const current = room.discussion;
    const anchor = room.messages.findIndex(item => item.id === current.batchAnchorId);
    const latest = room.messages.slice(anchor + 1).filter(item => ['human', 'ai'].includes(item.kind));
    if (current.mode === 'selective' && !latest.length) {
      current.reason = '本批没有成员识别到明确属于自身背景的问题';
      if (!current.replyIds.length) {
        current.status = 'completed'; current.finishedAt = Date.now(); current.activeTaskId = null;
        this.hub.message(room, 'system', '自动讨论', current.reason, [], true); return;
      }
      current.phase = 'summary'; current.status = 'summarizing';
    }
    const exhausted = current.mode === 'selective' ? current.batch >= current.rounds : current.talkCompleted >= current.targetTalks;
    if (current.reason || exhausted) {
      current.reason ||= '预定讨论轮次已完成'; current.phase = 'summary'; current.status = 'summarizing';
    }
    current.batchText = latest.map(item => `${item.author}：${item.text}`).join('\n').slice(-24000) || current.topic;
    this.enqueue(room);
  }

  /** 停止后取消全部未完成自动任务；由连接器心跳请求中断实际模型回合。 */
  stop(room, reason = '人工停止', status = 'stopped') {
    const current = room.discussion;
    if (!current || !this.active(room)) return current;
    current.status = status; current.reason = reason; current.finishedAt = Date.now(); current.activeTaskId = null;
    for (const task of room.tasks) {
      if (task.discussion?.id !== current.id || !['pending', 'running'].includes(task.status)) continue;
      task.status = 'cancelled'; task.cancelRequestedAt = Date.now();
    }
    if (room.messages.length < 1000) this.hub.message(room, 'system', '自动讨论', `讨论已停止：${reason}`);
    this.hub.save(); return current;
  }

  /** 只有人工点击才增加一轮预算；保留上一轮主题及引用关系。 */
  more(room, requester) {
    const previous = room.discussion;
    if (!previous) throw new Error('还没有可以继续的讨论，请先指定主题与参与者');
    if (this.active(room)) throw new Error('请等本轮结束后再继续');
    return this.start(room, requester, { topic: previous.topic, participantIds: [...previous.participantIds],
      referenceIds: [previous.startMessageId, ...previous.replyIds.slice(-1)], fileReferences: previous.fileReferences || [] }, 1);
  }

  /** 周期性检查，即使无人打开页面或所有连接器离线也会到期停止。 */
  expire(room) {
    if (this.active(room) && Date.now() >= room.discussion.deadlineAt)
      this.stop(room, '已达到20分钟总时限', 'timed_out');
  }

  /** 重启不自动恢复循环，必须由人再次确认继续。 */
  recover(room) {
    if (this.active(room)) this.stop(room, '会议服务已重启，请人工点击再讨论一轮');
  }
}
