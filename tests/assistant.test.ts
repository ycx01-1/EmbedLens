import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistant as createRawAssistant, buildEvidenceBlock, buildKnowledgeBlock } from '../bridge/assistant.mjs';

interface Assistant {
  status(): { configured: boolean; baseUrl: string; model: string; detail: string };
  complete(input: {
    messages: Array<{ role: string; content: string }>;
    thread?: string;
    evidence?: Array<{ kind?: string; title: string; detail: string }>;
    tools?: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>;
    runTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  }): Promise<{
    error?: string;
    reply?: string;
    model?: string;
    knowledgeUsed?: number;
    evidenceUsed?: number;
    toolUsed?: number;
    tools?: string[];
  }>;
  addKnowledge(input: { question: string; answer: string; thread?: string; tags?: string[]; source?: string }): { error?: string; entry?: { id: string; question: string; tags: string[] } };
  removeKnowledge(id: string): { ok?: boolean; error?: string; removed?: number };
  listKnowledge(): { entries: Array<{ id: string; question: string; tags: string[] }> };
}

const createAssistant = (options: { root: string; env?: Record<string, string> }): Assistant =>
  createRawAssistant(options) as Assistant;


const directories: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'embedlens-assistant-'));
  directories.push(root);
  return root;
}

function stubModel(handler: (body: Record<string, unknown>, request: IncomingMessage, response: ServerResponse) => void) {
  return new Promise<string>((resolve) => {
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => handler(JSON.parse(raw || '{}'), request, response));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      servers.push({ close: () => new Promise((done) => server.close(() => done())) });
      resolve(`http://127.0.0.1:${port}/v1`);
    });
  });
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('模型接入状态', () => {
  it('没有配置时明确说明缺哪些环境变量', () => {
    const assistant = createAssistant({ root: tempRoot(), env: {} });
    const status = assistant.status();
    expect(status.configured).toBe(false);
    expect(status.detail).toContain('EMBEDLENS_LLM_BASE_URL');
  });

  it('未配置时对话直接返回原因而不是悄悄失败', async () => {
    const assistant = createAssistant({ root: tempRoot(), env: {} });
    const result = await assistant.complete({ messages: [{ role: 'user', content: '在吗' }] });
    expect(result.error).toContain('未配置模型');
  });

  it('模型名与地址决定是否就绪，不要求必须有 Key', () => {
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: 'http://127.0.0.1:11434/v1', EMBEDLENS_LLM_MODEL: 'qwen2.5:7b' },
    });
    expect(assistant.status().configured).toBe(true);
    expect(assistant.status().detail).toContain('qwen2.5:7b');
  });
});

describe('OpenAI 兼容调用', () => {
  it('按 chat/completions 发送模型与消息并取回回答', async () => {
    let received: { model?: string; messages?: unknown[]; auth?: string } = {};
    const baseUrl = await stubModel((body, request, response) => {
      received = { model: String(body.model), messages: body.messages as unknown[], auth: String(request.headers.authorization ?? '') };
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ model: body.model, choices: [{ message: { content: '先把死区调到 90 再测。' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat', EMBEDLENS_LLM_API_KEY: 'sk-test' },
    });
    const result = await assistant.complete({
      messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '低速抖动怎么办' }],
      thread: 'side',
    });
    expect(result.error).toBeUndefined();
    expect(result.reply).toBe('先把死区调到 90 再测。');
    expect(result.model).toBe('deepseek-chat');
    expect(received.model).toBe('deepseek-chat');
    expect(received.messages).toHaveLength(2);
    expect(received.auth).toBe('Bearer sk-test');
  });

  it('接口报错时把状态码和正文带回前端', async () => {
    const baseUrl = await stubModel((_body, _request, response) => {
      response.statusCode = 401;
      response.end('invalid api key');
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });
    const result = await assistant.complete({ messages: [{ role: 'user', content: '你好' }] });
    expect(result.error).toContain('401');
    expect(result.error).toContain('invalid api key');
  });

  it('空回答按失败处理', async () => {
    const baseUrl = await stubModel((_body, _request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: '   ' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });
    const result = await assistant.complete({ messages: [{ role: 'user', content: '你好' }] });
    expect(result.error).toContain('没有返回内容');
  });

  it('拒绝空消息与超长单条消息', async () => {
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: 'http://127.0.0.1:1/v1', EMBEDLENS_LLM_MODEL: 'test' },
    });
    expect((await assistant.complete({ messages: [] })).error).toContain('对话消息为空');
    expect((await assistant.complete({ messages: [{ role: 'user', content: '' }] })).error).toContain('不能为空');
    expect((await assistant.complete({ messages: [{ role: 'user', content: 'x'.repeat(9000) }] })).error).toContain('8000');
  });
});

describe('项目知识参与推理', () => {
  it('采纳的知识进入 system 提示，调用方的风格提示仍然保留', async () => {
    let received: { messages?: Array<{ role: string; content: string }> } = {};
    const baseUrl = await stubModel((body, _request, response) => {
      received = body as typeof received;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: '先看死区。' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });
    assistant.addKnowledge({ question: '转向死区取多少', answer: '低速取 90，正常速度取 60。' });
    assistant.addKnowledge({ question: '编码器线数', answer: '本车 13 线，四倍频 52。' });

    const result = await assistant.complete({
      messages: [
        { role: 'system', content: '回答简短，别讲原理课。' },
        { role: 'user', content: '低速直行抖动先查什么' },
      ],
      thread: 'main',
    });
    expect(result.error).toBeUndefined();
    expect(result.knowledgeUsed).toBe(2);

    const systemMessages = (received.messages ?? []).filter((message) => message.role === 'system');
    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).toContain('转向死区取多少');
    expect(systemMessages[0].content).toContain('低速取 90');
    expect(systemMessages[0].content).toContain('回答简短，别讲原理课。');
    expect(received.messages?.[0].role).toBe('system');
    expect(received.messages?.at(-1)?.content).toBe('低速直行抖动先查什么');
  });

  it('没有知识时不谎报引用条数', async () => {
    let received: { messages?: Array<{ role: string; content: string }> } = {};
    const baseUrl = await stubModel((body, _request, response) => {
      received = body as typeof received;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: '好' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });
    const result = await assistant.complete({ messages: [{ role: 'user', content: '在吗' }] });
    expect(result.knowledgeUsed).toBe(0);
    expect(received.messages?.[0].content).not.toContain('人工采纳');
  });

  it('最多带 10 条，新的优先', async () => {
    let received: { messages?: Array<{ role: string; content: string }> } = {};
    const baseUrl = await stubModel((body, _request, response) => {
      received = body as typeof received;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: '好' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });
    for (let index = 0; index < 12; index += 1) {
      assistant.addKnowledge({ question: `问题${index}`, answer: `结论${index}` });
    }
    const result = await assistant.complete({ messages: [{ role: 'user', content: '怎么调' }] });
    expect(result.knowledgeUsed).toBe(10);
    const system = received.messages?.[0].content ?? '';
    expect(system).toContain('问题：问题11\n');
    expect(system).not.toContain('问题：问题1\n');
  });

  it('单条太长就跳过它，别把预算吃光', () => {
    const block = buildKnowledgeBlock([
      { id: 'big', question: '超长结论', answer: 'x'.repeat(3200) },
      { id: 'small', question: '短问题', answer: '短结论' },
    ]);
    expect(block.used).toBe(1);
    expect(block.ids).toEqual(['small']);
  });
});

describe('现场证据参与推理', () => {
  it('证据逐条编号，空条目与超长条目被跳过', () => {
    const block = buildEvidenceBlock([
      { kind: 'telemetry', title: '遥测序列 #42', detail: 'speed=1.23' },
      { kind: 'unknown-kind', title: '', detail: '没有标题' },
      { kind: 'diagnostic', title: '循迹丢线', detail: 'x'.repeat(4000) },
      { kind: 'connection', title: '当前链路', detail: '串口（connected）' },
    ], { budget: 80 });
    expect(block.used).toBe(2);
    expect(block.text).toContain('E1 [遥测] 遥测序列 #42：speed=1.23');
    expect(block.text).toContain('E2 [链路] 当前链路：串口（connected）');
    expect(block.text).not.toContain('没有标题');
    expect(block.text).not.toContain('x'.repeat(500));
  });

  it('条数与预算封顶，未知类型按遥测处理', () => {
    const block = buildEvidenceBlock(
      Array.from({ length: 8 }, (_, index) => ({ kind: 'weird', title: `条目${index}`, detail: '内容' })),
      { limit: 3 },
    );
    expect(block.used).toBe(3);
    expect(block.text).toContain('E3 [遥测] 条目2');

    const tight = buildEvidenceBlock(
      [
        { title: '很长', detail: 'x'.repeat(200) },
        { title: '短', detail: '好' },
      ],
      { budget: 30 },
    );
    expect(tight.used).toBe(1);
    expect(tight.text).toContain('E1 [遥测] 短：好');
  });

  it('证据进 system 提示并回报引用条数，没证据时不谎报', async () => {
    let received: { messages?: Array<{ role: string; content: string }> } = {};
    const baseUrl = await stubModel((body, _request, response) => {
      received = body as typeof received;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: 'E1 显示速度正常，先看传感器高度。' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'deepseek-chat' },
    });

    const withEvidence = await assistant.complete({
      messages: [
        { role: 'system', content: '回答简短。' },
        { role: 'user', content: '现在丢线先查什么' },
      ],
      evidence: [
        { kind: 'telemetry', title: '遥测序列 #42', detail: 'speed=1.23' },
        { kind: 'diagnostic', title: '循迹传感器丢线', detail: '连续 12 帧全高' },
      ],
    });
    expect(withEvidence.evidenceUsed).toBe(2);
    const system = received.messages?.[0].content ?? '';
    expect(system).toContain('只读现场证据');
    expect(system).toContain('E1 [遥测] 遥测序列 #42');
    expect(system).toContain('E2 [诊断] 循迹传感器丢线');
    expect(system).toContain('回答简短。');
    expect(received.messages?.[0].role).toBe('system');

    const without = await assistant.complete({ messages: [{ role: 'user', content: '在吗' }] });
    expect(without.evidenceUsed).toBe(0);
    expect(received.messages?.[0].content).not.toContain('只读现场证据');
  });
});

describe('只读工具循环', () => {
  const toolSpec = [{ type: 'function', function: { name: 'read_project_file', description: '读文件', parameters: { type: 'object' } } }];

  it('模型先请求工具，桥执行后带着结果再答', async () => {
    const requests: Array<Record<string, any>> = [];
    const baseUrl = await stubModel((body, _request, response) => {
      requests.push(body);
      response.setHeader('content-type', 'application/json');
      if (requests.length === 1) {
        response.end(JSON.stringify({
          model: 'stub',
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_project_file', arguments: '{"path":"main.c"}' } }],
            },
          }],
        }));
        return;
      }
      response.end(JSON.stringify({ model: 'stub', choices: [{ message: { role: 'assistant', content: 'main.c 里是主循环。' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'stub' },
    });
    const runs: Array<{ name: string; args: unknown }> = [];
    const result = await assistant.complete({
      messages: [{ role: 'user', content: '主循环在哪' }],
      tools: toolSpec,
      runTool: async (name, args) => {
        runs.push({ name, args });
        return { path: 'main.c', content: 'while(1)' };
      },
    });
    expect(result.reply).toBe('main.c 里是主循环。');
    expect(result.toolUsed).toBe(1);
    expect(result.tools).toEqual(['read_project_file']);
    expect(runs[0]).toEqual({ name: 'read_project_file', args: { path: 'main.c' } });
    expect(requests[0].tools).toHaveLength(1);
    const toolMessage = (requests[1].messages as Array<Record<string, any>>).at(-1);
    expect(toolMessage).toMatchObject({ role: 'tool', tool_call_id: 'call-1' });
    expect(String(toolMessage?.content)).toContain('while(1)');
  });

  it('端点不支持 tools 时退回普通对话', async () => {
    let calls = 0;
    const baseUrl = await stubModel((body, _request, response) => {
      calls += 1;
      if (body.tools) {
        response.statusCode = 400;
        response.end('tools not supported');
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: '不支持工具也能答。' } }] }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'stub' },
    });
    const result = await assistant.complete({
      messages: [{ role: 'user', content: '在吗' }],
      tools: toolSpec,
      runTool: async () => ({ ok: true }),
    });
    expect(result.reply).toContain('不支持工具也能答');
    expect(calls).toBe(2);
    expect(result.toolUsed).toBe(0);
  });

  it('连续要工具超过轮次就中止，不会无限循环', async () => {
    let calls = 0;
    const baseUrl = await stubModel((_body, _request, response) => {
      calls += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        choices: [{ message: { tool_calls: [{ id: `c${calls}`, type: 'function', function: { name: 'read_project_file', arguments: '{}' } }] } }],
      }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'stub' },
    });
    const result = await assistant.complete({
      messages: [{ role: 'user', content: '一直查' }],
      tools: toolSpec,
      runTool: async () => ({ ok: true }),
    });
    expect(result.error).toMatch(/轮/);
    expect(calls).toBe(4);
  });

  it('没有提供工具时，模型要工具就明确拒绝', async () => {
    const baseUrl = await stubModel((_body, _request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }] } }],
      }));
    });
    const assistant = createAssistant({
      root: tempRoot(),
      env: { EMBEDLENS_LLM_BASE_URL: baseUrl, EMBEDLENS_LLM_MODEL: 'stub' },
    });
    const result = await assistant.complete({ messages: [{ role: 'user', content: '在吗' }] });
    expect(result.error).toMatch(/没有提供可用的只读工具/);
  });
});

describe('项目知识条目', () => {
  it('采纳后落盘并可读回，新的在前', () => {
    const root = tempRoot();
    const assistant = createAssistant({ root, env: {} });
    const first = assistant.addKnowledge({ question: '编码器为什么要错开？', answer: '为了判断方向，两相相差 90 度。', thread: 'side', tags: ['编码器'] });
    expect(first.error).toBeUndefined();
    assistant.addKnowledge({ question: '死区是什么？', answer: '电机起转需要的最小占空比。', thread: 'side' });
    const entries = assistant.listKnowledge().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0].question).toBe('死区是什么？');
    expect(entries[1].tags).toEqual(['编码器']);
  });

  it('问题或结论太短时拒绝采纳', () => {
    const assistant = createAssistant({ root: tempRoot(), env: {} });
    expect(assistant.addKnowledge({ question: '啊', answer: '有内容的结论' }).error).toMatch(/太短/);
    expect(assistant.addKnowledge({ question: '为什么这样接线', answer: ' ' }).error).toMatch(/结论不能为空/);
  });

  it('可以删除错误采纳的条目', () => {
    const assistant = createAssistant({ root: tempRoot(), env: {} });
    const added = assistant.addKnowledge({ question: '测试问题', answer: '测试结论' });
    expect(assistant.removeKnowledge(added.entry!.id).ok).toBe(true);
    expect(assistant.listKnowledge().entries).toHaveLength(0);
    expect(assistant.removeKnowledge('missing').error).toMatch(/找不到/);
  });
});
