import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * 双对话的模型与知识层。
 *
 * 模型走 OpenAI 兼容接口，凭据只留在桥进程的环境变量里，渲染进程永远拿不到 Key。
 * 被采纳的答疑落成项目知识条目，存进 <项目>/.embedlens/knowledge.json，供面板检索引用。
 */
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 8000;
const MAX_KNOWLEDGE_ENTRIES = 300;
const MAX_KNOWLEDGE_IN_PROMPT = 10;
const MAX_KNOWLEDGE_CHARS = 3000;
const MAX_EVIDENCE_ITEMS = 10;
const MAX_EVIDENCE_CHARS = 2200;
const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS = 4;
const MAX_TOOL_SPECS = 8;
const MAX_TOOL_RESULT_CHARS = 6000;
const REQUEST_TIMEOUT_MS = 90_000;
const EVIDENCE_KINDS = {
  connection: '链路',
  telemetry: '遥测',
  parameter: '参数',
  pins: '引脚',
  diagnostic: '诊断',
};

const BASE_SYSTEM_PROMPT = [
  '你是 EmbedLens 的嵌入式调试助手，服务对象是拿真实开发板（STM32 起步）调电机与传感器的工程师。',
  '回答先给结论，再给要改的参数、代码或接线，最后给一条能在板子上验证的办法。',
  '不确定的地方直接说不确定，不要编造寄存器位定义、工具输出或不存在的引脚。',
].join('\n');

/**
 * 把被采纳的项目知识压成 system 提示里的一段：新的优先，总字数封顶，
 * 单条太长就跳过它去找更短的旧条目，避免一条长结论把预算吃完。
 */
export function buildKnowledgeBlock(entries, { limit = MAX_KNOWLEDGE_IN_PROMPT, budget = MAX_KNOWLEDGE_CHARS } = {}) {
  const picked = [];
  let used = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (picked.length >= limit) break;
    const question = String(entry?.question ?? '').trim();
    const answer = String(entry?.answer ?? '').trim();
    if (!question || !answer) continue;
    const line = `- 问题：${question}\n  结论：${answer}`;
    if (used + line.length > budget) continue;
    used += line.length;
    picked.push({ id: String(entry?.id ?? ''), line });
  }
  if (picked.length === 0) return { text: '', used: 0, ids: [] };
  return {
    text: [
      `下面 ${picked.length} 条是本项目已经过人工采纳的知识（按时间从新到旧），回答时优先遵循；如果和当前问题冲突，先指出冲突再给方案。`,
      ...picked.map((item) => item.line),
    ].join('\n'),
    used: picked.length,
    ids: picked.map((item) => item.id).filter(Boolean),
  };
}

/**
 * 现场证据块：只收面板实测值与规则诊断，逐条编号，便于回答里引用。
 * 单条过长或整块超预算就跳过，不把预算耗在一条日志上。
 */
export function buildEvidenceBlock(evidence, { limit = MAX_EVIDENCE_ITEMS, budget = MAX_EVIDENCE_CHARS } = {}) {
  const picked = [];
  let used = 0;
  for (const item of Array.isArray(evidence) ? evidence : []) {
    if (picked.length >= limit) break;
    const title = String(item?.title ?? '').trim().slice(0, 80);
    const detail = String(item?.detail ?? '').trim().slice(0, 300);
    if (!title || !detail) continue;
    const kind = Object.prototype.hasOwnProperty.call(EVIDENCE_KINDS, item?.kind) ? item.kind : 'telemetry';
    const line = `E${picked.length + 1} [${EVIDENCE_KINDS[kind]}] ${title}：${detail}`;
    if (used + line.length > budget) continue;
    used += line.length;
    picked.push({ kind, line });
  }
  if (picked.length === 0) return { text: '', used: 0 };
  return {
    text: [
      `下面 ${picked.length} 条是本次从面板采集的只读现场证据（实测值，不是结论）。回答前面引用编号（E1、E2…）；证据不足就直接说不足，不要补造数据。`,
      ...picked.map((item) => item.line),
    ].join('\n'),
    used: picked.length,
  };
}

/** 我们的系统提示在前，调用方自己的风格提示居中，项目知识与现场证据兜底为事实来源。 */
export function composeSystemPrompt(userPrompt, knowledgeText, evidenceText = '') {
  return [BASE_SYSTEM_PROMPT, String(userPrompt ?? '').trim(), knowledgeText, evidenceText]
    .filter(Boolean)
    .join('\n\n');
}

export function createAssistant({ root = process.cwd(), env = process.env } = {}) {
  const stateDirectory = path.join(root, '.embedlens');
  const knowledgePath = path.join(stateDirectory, 'knowledge.json');
  const baseUrl = String(env.EMBEDLENS_LLM_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(env.EMBEDLENS_LLM_API_KEY ?? '').trim();
  const model = String(env.EMBEDLENS_LLM_MODEL ?? '').trim();
  const configured = Boolean(baseUrl && model);

  function status() {
    return {
      configured,
      baseUrl,
      model,
      detail: configured
        ? `模型已就绪：${model}`
        : '未配置模型：设置 EMBEDLENS_LLM_BASE_URL、EMBEDLENS_LLM_MODEL、EMBEDLENS_LLM_API_KEY 后重启桥；在此之前对话只能记录，不能回答',
    };
  }

  async function complete({ messages, thread = 'main', evidence, tools, runTool } = {}) {
    if (!configured) return { error: status().detail };
    if (!Array.isArray(messages) || messages.length === 0) return { error: '对话消息为空' };
    if (messages.length > MAX_MESSAGES) return { error: `一次最多发送 ${MAX_MESSAGES} 条消息，请先清空或新建对话` };
    const cleaned = [];
    for (const message of messages) {
      if (!message || typeof message.content !== 'string' || !message.content.trim()) return { error: '消息内容不能为空' };
      if (message.content.length > MAX_MESSAGE_CHARS) return { error: `单条消息超过 ${MAX_MESSAGE_CHARS} 字符` };
      const role = message.role === 'assistant' || message.role === 'system' ? message.role : 'user';
      cleaned.push({ role, content: message.content });
    }

    const toolSpecs = Array.isArray(tools) ? tools.slice(0, MAX_TOOL_SPECS) : [];
    const canUseTools = toolSpecs.length > 0 && typeof runTool === 'function';
    const toolRuns = [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      // 采纳过的项目知识参与推理：注入 system 提示，而不是当成又一轮用户发言。
      const knowledge = buildKnowledgeBlock(readKnowledge());
      const evidenceBlock = buildEvidenceBlock(evidence);
      const userSystem = cleaned.filter((message) => message.role === 'system').map((message) => message.content);
      let conversation = [
        { role: 'system', content: composeSystemPrompt(userSystem.join('\n\n'), knowledge.text, evidenceBlock.text) },
        ...cleaned.filter((message) => message.role !== 'system'),
      ];

      let includeTools = canUseTools;
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
        const body = { model, messages: conversation, temperature: 0.2, stream: false };
        if (includeTools) {
          body.tools = toolSpecs;
          body.tool_choice = 'auto';
        }
        const response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const text = await response.text();
        if (!response.ok) {
          // 有些 OpenAI 兼容端点不支持 tools：退回普通对话再试一次，而不是直接失败。
          if (includeTools && [400, 404, 422].includes(response.status)) {
            includeTools = false;
            round -= 1;
            continue;
          }
          return { error: `模型接口返回 ${response.status}：${text.slice(0, 300)}` };
        }
        let payload;
        try {
          payload = JSON.parse(text);
        } catch {
          return { error: '模型接口返回的不是 JSON' };
        }
        const message = payload?.choices?.[0]?.message;
        const calls = Array.isArray(message?.tool_calls) ? message.tool_calls.slice(0, MAX_TOOL_CALLS) : [];
        if (calls.length === 0) {
          const reply = message?.content;
          if (typeof reply !== 'string' || !reply.trim()) return { error: '模型没有返回内容' };
          return {
            reply: reply.trim(),
            model: String(payload.model ?? model),
            thread,
            usage: payload.usage ?? null,
            knowledgeUsed: knowledge.used,
            evidenceUsed: evidenceBlock.used,
            toolUsed: toolRuns.length,
            tools: toolRuns.map((item) => item.name),
          };
        }
        if (!canUseTools) return { error: '模型请求了工具，但桥没有提供可用的只读工具' };
        if (round >= MAX_TOOL_ROUNDS) return { error: `模型连续 ${MAX_TOOL_ROUNDS} 轮请求工具，已中止` };

        conversation = [
          ...conversation,
          { role: 'assistant', content: message?.content ?? '', tool_calls: calls },
        ];
        for (const call of calls) {
          const name = String(call?.function?.name ?? '');
          let args = {};
          try {
            args = JSON.parse(call?.function?.arguments || '{}');
          } catch {
            args = {};
          }
          let result;
          try {
            result = await runTool(name, args);
          } catch (error) {
            result = { error: `工具执行失败：${error instanceof Error ? error.message : String(error)}` };
          }
          conversation.push({
            role: 'tool',
            tool_call_id: String(call?.id ?? ''),
            content: JSON.stringify(result ?? {}).slice(0, MAX_TOOL_RESULT_CHARS),
          });
          toolRuns.push({ name, ok: !(result && result.error) });
        }
      }
      return { error: '工具调用轮次超限' };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { error: reason.includes('abort') ? '模型接口 90 秒未返回，已中止' : `调用模型失败：${reason}` };
    } finally {
      clearTimeout(timer);
    }
  }

  function readKnowledge() {
    if (!existsSync(knowledgePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(knowledgePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeKnowledge(entries) {
    mkdirSync(stateDirectory, { recursive: true });
    writeFileSync(knowledgePath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
  }

  /** 采纳一条答疑：问题、结论、依据与来源一并留档，之后可被引用。 */
  function addKnowledge({ question, answer, thread = 'side', tags = [], source = 'chat' } = {}) {
    const title = typeof question === 'string' ? question.trim() : '';
    const body = typeof answer === 'string' ? answer.trim() : '';
    if (title.length < 2) return { error: '知识条目的问题描述太短（至少 2 个字）' };
    if (body.length < 2) return { error: '知识条目的结论不能为空' };
    if (body.length > 4000) return { error: '结论超过 4000 字符，请精简后再采纳' };
    const entry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      thread: thread === 'main' ? 'main' : 'side',
      source: typeof source === 'string' && source ? source.slice(0, 40) : 'chat',
      question: title.slice(0, 300),
      answer: body,
      tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string' && tag.trim()).slice(0, 6) : [],
    };
    const entries = [entry, ...readKnowledge()].slice(0, MAX_KNOWLEDGE_ENTRIES);
    writeKnowledge(entries);
    return { ok: true, entry };
  }

  function removeKnowledge(id) {
    const entries = readKnowledge();
    const next = entries.filter((entry) => entry.id !== id);
    if (next.length === entries.length) return { error: '找不到这条知识' };
    writeKnowledge(next);
    return { ok: true, removed: entries.length - next.length };
  }

  return {
    root,
    status,
    complete,
    addKnowledge,
    removeKnowledge,
    listKnowledge: () => ({ root, entries: readKnowledge() }),
  };
}
