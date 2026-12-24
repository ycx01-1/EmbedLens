import { existsSync } from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createAssistant } from './assistant.mjs';
import { describeBuildTools, detectBuildTools, resolveBuildPlan, runBuild } from './builder.mjs';
import { createDebugSession, describeDebugTools, detectDebugTools, resolveDebugPlan, writeDebugTarget } from './debugger.mjs';
import { DeviceSession, describeTarget, validateTarget } from './session.mjs';
import { detectFlashTools, describeFlashTools, flashFirmware } from './flasher.mjs';
import { describeSvd, loadSvd, summarizeSvd } from './svd.mjs';
import { listDebugProbes, listMcuTargets } from './targets.mjs';
import { createReadOnlyTools } from './tools.mjs';
import { createProjectWorkspace } from './project.mjs';
import { Replayer } from './replay.mjs';
import { RecordingStore } from './store.mjs';
import { listSerialPorts } from './transports/serial.mjs';

export const BRIDGE_PROTOCOL = 'bridge/1';
const MAX_MESSAGE_BYTES = 256 * 1024;

/** 调试计划对前端只暴露可展示的字段，避免把内部结构泄漏成协议的一部分。 */
function describePlan(plan) {
  return {
    target: plan.target ?? null,
    targetLabel: plan.targetLabel ?? null,
    family: plan.family ?? null,
    probe: plan.probe ?? null,
    probeLabel: plan.probeLabel ?? null,
    mode: plan.mode ?? null,
    openocdArgs: plan.openocdArgs ?? [],
    gdbPort: plan.gdbPort ?? null,
    gdbTarget: plan.gdbTarget ?? null,
    flashAddress: plan.flashAddress ?? null,
    overridden: Boolean(plan.overridden),
    rtt: plan.rtt ?? null,
    source: plan.source ?? null,
    error: plan.error ?? null,
  };
}

/**
 * 本地硬件桥：唯一持有串口 / 套接字的进程。
 * 渲染进程只通过回环 WebSocket 收发数据行与命令，不再直接竞争硬件句柄。
 */
export function createBridgeServer({ port = 8787, host = '127.0.0.1', dbPath, projectRoot, logger = console } = {}) {
  const databaseFile = dbPath ?? path.join(process.cwd(), '.embedlens', 'recordings.db');
  const firmwareDirectory = path.join(process.cwd(), 'firmware');
  const workspace = createProjectWorkspace({
    root: projectRoot ?? process.env.EMBEDLENS_PROJECT_ROOT ?? (existsSync(firmwareDirectory) ? firmwareDirectory : process.cwd()),
  });
  const assistant = createAssistant({ root: workspace.root });
  // 对话只能调用只读工具：看文件、看工具链、看 SVD、看串口；不会动硬件。
  const readOnlyTools = createReadOnlyTools({ workspace, projectRoot: workspace.root });
  let store = null;
  let server = null;
  let actualPort = port;

  async function start() {
    store = new RecordingStore(databaseFile);
    server = new WebSocketServer({ host, port, maxPayload: MAX_MESSAGE_BYTES });
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    actualPort = server.address().port;
    server.on('connection', (socket) => handleConnection(socket));
    logger.info?.(`[bridge] 监听 ws://${host}:${actualPort}/control · 记录库 ${databaseFile}`);
    return { port: actualPort, host, dbPath: databaseFile };
  }

  function handleConnection(socket) {
    const context = { socket, session: null, replayer: null, closed: false, flashing: false, building: false, debug: null };

    const send = (message) => {
      if (context.closed || socket.readyState !== 1) return;
      socket.send(JSON.stringify(message));
    };

    socket.on('message', (raw) => {
      if (raw.length > MAX_MESSAGE_BYTES) {
        send({ type: 'error', code: 'message-too-large', message: '消息超过 256 KB，已忽略' });
        return;
      }
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        send({ type: 'error', code: 'invalid-json', message: '桥控制消息必须是 JSON 对象' });
        return;
      }
      void handleMessage(context, message, send);
    });

    socket.on('close', () => {
      context.closed = true;
      void teardown(context);
    });
    socket.on('error', (error) => logger.warn?.(`[bridge] 客户端连接错误：${error.message}`));
  }

  async function handleMessage(context, message, send) {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      send({ type: 'error', code: 'invalid-message', message: '缺少消息类型' });
      return;
    }
    const requestId = typeof message.requestId === 'string' ? message.requestId : undefined;

    try {
      switch (message.type) {
        case 'hello':
          send({
            type: 'welcome',
            requestId,
            protocol: BRIDGE_PROTOCOL,
            version: '0.2.0',
            dbPath: databaseFile,
            capabilities: ['serial', 'bluetooth-com', 'tcp', 'udp', 'record', 'replay', 'bookmarks', 'flash', 'files', 'chat', 'knowledge', 'build', 'debug', 'mcu51-shell'],
            targets: ['serial', 'tcp', 'udp'],
            projectRoot: workspace.root,
            llm: { configured: assistant.status().configured, model: assistant.status().model },
          });
          return;

        case 'ping':
          send({ type: 'pong', requestId });
          return;

        case 'ports.list': {
          const ports = await listSerialPorts();
          send({ type: 'ports', requestId, ports });
          return;
        }

        // 烧录走 ST-Link 的 USB 探测，不占用串口会话；同一条连接同时只允许一个烧录任务。
        case 'flash.tools': {
          const tools = await detectFlashTools();
          const plan = resolveDebugPlan(workspace.root);
          send({
            type: 'flash.tools',
            requestId,
            tools,
            summary: describeFlashTools(tools, { target: plan.target, probe: plan.probe }),
          });
          return;
        }

        case 'flash.write': {
          if (context.flashing) {
            send({ type: 'error', requestId, code: 'flash-busy', message: '上一次烧录还没结束，请等它完成或超时' });
            return;
          }
          const file = typeof message.file === 'string' ? message.file.trim() : '';
          const plan = resolveDebugPlan(workspace.root);
          if (plan.error) {
            send({ type: 'error', requestId, code: 'invalid-target', message: plan.error });
            return;
          }
          // 地址可以留空：按主控的 Flash 基地址走，避免换主控后还要手工改地址。
          const address = typeof message.address === 'string' && message.address.trim() ? message.address.trim() : plan.flashAddress;
          if (!/^0x[0-9a-f]{1,8}$/i.test(address)) {
            send({ type: 'error', requestId, code: 'invalid-address', message: '烧录地址必须是 0x 开头的十六进制，例如 0x08000000' });
            return;
          }
          if (typeof message.tool === 'string' && !/^[a-z0-9-]{1,24}$/i.test(message.tool)) {
            send({ type: 'error', requestId, code: 'invalid-tool', message: `未知烧录工具：${message.tool}` });
            return;
          }
          context.flashing = true;
          logger.info?.(`[bridge] 开始烧录 ${file} → ${address}（${plan.targetLabel} + ${plan.probeLabel}）`);
          try {
            const result = await flashFirmware({
              file,
              address,
              target: plan.target,
              probe: plan.probe,
              port: typeof message.port === 'string' ? message.port.trim() : '',
              tool: typeof message.tool === 'string' ? message.tool : undefined,
              onLog: (line) => send({ type: 'flash.log', requestId, line }),
            });
            logger.info?.(`[bridge] 烧录${result.ok ? '成功' : '失败'}${result.ok ? '' : `：${result.error ?? '未知原因'}`}`);
            send({ type: 'flash.done', requestId, ...result });
          } finally {
            context.flashing = false;
          }
          return;
        }

        // 面板内开发环境：列文件、读文件、写文件（写前备份 + 变更记录）与仓库改动。
        case 'project.tree':
          send({ type: 'project.tree', requestId, ...workspace.listFiles() });
          return;

        case 'file.read': {
          const result = workspace.readFile(message.path);
          if (result.error) {
            send({ type: 'error', requestId, code: 'file-read-failed', message: result.error });
            return;
          }
          send({ type: 'file.content', requestId, ...result });
          return;
        }

        case 'file.write': {
          const result = workspace.writeFile({ filePath: message.path, content: message.content, reason: message.reason });
          if (result.error) {
            send({ type: 'error', requestId, code: 'file-write-failed', message: result.error });
            return;
          }
          logger.info?.(`[bridge] 写入 ${result.path}（+${result.entry.added}/-${result.entry.removed}）：${result.entry.reason}`);
          send({ type: 'file.written', requestId, ...result });
          return;
        }

        case 'changelog.list':
          send({ type: 'changelog', requestId, root: workspace.root, entries: workspace.readChangeLog() });
          return;

        case 'git.summary':
          send({ type: 'git.summary', requestId, ...(await workspace.readGitSummary()) });
          return;

        // 主控/探针：只读列表与当前解析结果，不需要探测工具，面板打开就能显示。
        case 'debug.targets': {
          const plan = resolveDebugPlan(workspace.root);
          send({
            type: 'debug.targets',
            requestId,
            targets: listMcuTargets(),
            probes: listDebugProbes(),
            plan: describePlan(plan),
          });
          return;
        }

        // 切换主控/探针会写进项目的 embedlens.debug.json，让下次启动直接沿用。
        case 'debug.target': {
          if (context.debug?.active) {
            send({ type: 'error', requestId, code: 'debug-busy', message: '调试会话正在运行，先停止再切换主控' });
            return;
          }
          const result = writeDebugTarget(workspace.root, {
            target: message.target,
            probe: message.probe,
            gdbPort: message.gdbPort,
            gdbTarget: message.gdbTarget,
          });
          if (result.error) {
            send({ type: 'error', requestId, code: 'invalid-target', message: result.error });
            return;
          }
          logger.info?.(`[bridge] 调试目标切换为 ${result.plan.targetLabel} + ${result.plan.probeLabel}`);
          send({
            type: 'debug.target',
            requestId,
            targets: listMcuTargets(),
            probes: listDebugProbes(),
            plan: describePlan(result.plan),
          });
          return;
        }

        // 面板内调试：OpenOCD + GDB(MI) 读现场、暂停/继续、取调用栈。
        case 'debug.tools': {
          const tools = await detectDebugTools();
          const plan = resolveDebugPlan(workspace.root);
          send({
            type: 'debug.tools',
            requestId,
            tools,
            summary: describeDebugTools(tools, { mode: plan.mode }),
            plan: describePlan(plan),
            targets: listMcuTargets(),
            probes: listDebugProbes(),
            active: Boolean(context.debug?.active),
          });
          return;
        }

        // SVD：外设/寄存器/位域描述，面板先拿摘要，点开某个外设再逐寄存器读。
        case 'debug.svd': {
          const loaded = loadSvd(workspace.root);
          if (loaded.error) {
            send({ type: 'error', requestId, code: 'svd-unavailable', message: loaded.error });
            return;
          }
          send({
            type: 'debug.svd',
            requestId,
            ...summarizeSvd(loaded, loaded.file),
            source: loaded.source,
            summary: describeSvd(loaded, loaded.file),
          });
          return;
        }

        case 'debug.peripheral': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const name = typeof message.name === 'string' ? message.name.trim() : '';
          if (!name) {
            send({ type: 'error', requestId, code: 'invalid-peripheral', message: '缺少外设名，例如 GPIOA' });
            return;
          }
          const result = await context.debug.peripheralRegisters(name);
          if (result.error) {
            send({ type: 'error', requestId, code: 'peripheral-read-failed', message: result.error });
            return;
          }
          send({ type: 'debug.peripheral', requestId, ...result });
          return;
        }

        case 'debug.start': {
          if (resolveDebugPlan(workspace.root).mode === 'serial-isp') {
            send({ type: 'error', requestId, code: 'debug-unavailable', message: 'STC89C52 没有 SWD/JTAG，请在「连接调试目标」选择硬件桥 → 串口 → AI51 Shell（9600 baud）进行串口 shell 调试' });
            return;
          }
          if (!context.debug) {
            context.debug = createDebugSession({
              root: workspace.root,
              onLog: (line) => send({ type: 'debug.log', line }),
              onRtt: (line) => send({ type: 'debug.rtt', line }),
              onEvent: (event) => send({ type: 'debug.event', event }),
            });
          }
          const result = await context.debug.start();
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-start-failed', message: result.error });
            return;
          }
          send({ type: 'debug.started', requestId, detail: result.detail });
          return;
        }

        case 'debug.stop':
          context.debug?.stop();
          context.debug = null;
          send({ type: 'debug.stopped', requestId });
          return;

        case 'debug.registers': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const result = await context.debug.registers();
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-read-failed', message: result.error });
            return;
          }
          send({ type: 'debug.registers', requestId, ...result });
          return;
        }

        case 'debug.backtrace': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const result = await context.debug.backtrace();
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-read-failed', message: result.error });
            return;
          }
          send({ type: 'debug.stack', requestId, frames: result.frames });
          return;
        }

        case 'debug.resume':
        case 'debug.halt': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const result = message.type === 'debug.resume' ? await context.debug.resume() : await context.debug.halt();
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-control-failed', message: result.error });
            return;
          }
          send({ type: 'debug.control', requestId, action: message.type === 'debug.resume' ? 'resume' : 'halt' });
          return;
        }

        // 断点：面板上按「文件:行」插入，命中后 gdb 的 *stopped 会以 debug.event 推回。
        case 'debug.breakpoints': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const result = await context.debug.breakpoints();
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-breakpoint-failed', message: result.error });
            return;
          }
          send({ type: 'debug.breakpoints', requestId, breakpoints: result.breakpoints });
          return;
        }

        case 'debug.breakpoint.add': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const file = typeof message.file === 'string' ? message.file.trim() : '';
          const line = Number(message.line);
          if (!file || !Number.isInteger(line) || line <= 0) {
            send({ type: 'error', requestId, code: 'invalid-breakpoint', message: '断点需要源文件与大于 0 的行号' });
            return;
          }
          const result = await context.debug.addBreakpoint({ file, line });
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-breakpoint-failed', message: result.error });
            return;
          }
          send({ type: 'debug.breakpoints', requestId, breakpoints: result.breakpoints, added: result.added ?? null });
          return;
        }

        case 'debug.breakpoint.remove': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const id = Number(message.id);
          if (!Number.isInteger(id) || id <= 0) {
            send({ type: 'error', requestId, code: 'invalid-breakpoint', message: '断点编号必须是正整数' });
            return;
          }
          const result = await context.debug.removeBreakpoint(id);
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-breakpoint-failed', message: result.error });
            return;
          }
          send({ type: 'debug.breakpoints', requestId, breakpoints: result.breakpoints });
          return;
        }

        // RTT：固件 printf 走调试探针的内存通道，不占串口；日志逐行推给面板。
        // 监视点与单步：监视表达式由 gdb 求值，单步停下同样以 debug.event 回到面板。
        case 'debug.breakpoint.watch': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const expression = typeof message.expression === 'string' ? message.expression.trim() : '';
          const kind = typeof message.kind === 'string' ? message.kind : 'write';
          if (!expression) {
            send({ type: 'error', requestId, code: 'invalid-breakpoint', message: '请填写要监视的变量或地址，例如 speedLeft 或 *(int*)0x20000000' });
            return;
          }
          if (!['write', 'read', 'access'].includes(kind)) {
            send({ type: 'error', requestId, code: 'invalid-breakpoint', message: '监视类型只能是 write / read / access' });
            return;
          }
          const result = await context.debug.addWatchpoint({ expression, kind });
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-breakpoint-failed', message: result.error });
            return;
          }
          send({ type: 'debug.breakpoints', requestId, breakpoints: result.breakpoints, added: result.added ?? null });
          return;
        }

        case 'debug.step': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const action = typeof message.action === 'string' ? message.action : 'next';
          if (!['next', 'step', 'finish'].includes(action)) {
            send({ type: 'error', requestId, code: 'invalid-step', message: '单步动作只能是 next / step / finish' });
            return;
          }
          const result = await context.debug.step(action);
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-step-failed', message: result.error });
            return;
          }
          send({ type: 'debug.step', requestId, action: result.action });
          return;
        }

        case 'debug.rtt.start': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const options = {};
          if (typeof message.address === 'string' && message.address.trim()) options.address = message.address.trim();
          if (typeof message.size === 'string' && message.size.trim()) options.size = message.size.trim();
          if (Number.isInteger(message.port) && message.port > 0) options.port = message.port;
          if (Number.isInteger(message.channel) && message.channel >= 0) options.channel = message.channel;
          const result = await context.debug.rttStart(options);
          if (result.error) {
            send({ type: 'error', requestId, code: 'debug-rtt-failed', message: result.error });
            return;
          }
          send({ type: 'debug.rtt.started', requestId, rtt: result.rtt });
          return;
        }

        case 'debug.rtt.stop': {
          if (!context.debug?.active) {
            send({ type: 'error', requestId, code: 'no-debug', message: '调试会话未启动' });
            return;
          }
          const result = await context.debug.rttStop();
          send({ type: 'debug.rtt.stopped', requestId, rtt: result.rtt });
          return;
        }

        // 面板内编译：工具链探测、当前构建配置、执行并逐行回传日志。
        case 'build.tools': {
          const tools = await detectBuildTools();
          const plan = resolveBuildPlan(workspace.root);
          send({
            type: 'build.tools',
            requestId,
            tools,
            summary: describeBuildTools(tools),
            plan: { source: plan.source ?? null, command: plan.command ?? null, args: plan.args ?? [], error: plan.error ?? null },
          });
          return;
        }

        case 'build.run': {
          if (context.building) {
            send({ type: 'error', requestId, code: 'build-busy', message: '上一次编译还没结束' });
            return;
          }
          context.building = true;
          logger.info?.('[bridge] 开始编译');
          try {
            const result = await runBuild({
              root: workspace.root,
              onLog: (line) => send({ type: 'build.log', requestId, line }),
            });
            logger.info?.(`[bridge] 编译${result.ok ? '成功' : '失败'}${result.ok ? '' : `：${result.error ?? result.errors?.[0]?.message ?? '未知原因'}`}`);
            send({ type: 'build.done', requestId, ...result });
          } finally {
            context.building = false;
          }
          return;
        }

        // 双对话：主项目对话与旁路答疑共用同一个 OpenAI 兼容后端，Key 只留在桥进程。
        case 'llm.status':
          send({ type: 'llm.status', requestId, ...assistant.status(), tools: readOnlyTools.names });
          return;

        case 'chat.complete': {
          const result = await assistant.complete({
            messages: message.messages,
            thread: message.thread,
            evidence: message.evidence,
            tools: readOnlyTools.specs,
            runTool: (name, args) => readOnlyTools.run(name, args),
          });
          if (result.error) {
            send({ type: 'error', requestId, code: 'chat-failed', message: result.error });
            return;
          }
          send({ type: 'chat.reply', requestId, ...result });
          return;
        }

        case 'knowledge.list':
          send({ type: 'knowledge', requestId, ...assistant.listKnowledge() });
          return;

        case 'knowledge.add': {
          const result = assistant.addKnowledge({
            question: message.question,
            answer: message.answer,
            thread: message.thread,
            tags: message.tags,
            source: message.source,
          });
          if (result.error) {
            send({ type: 'error', requestId, code: 'knowledge-failed', message: result.error });
            return;
          }
          logger.info?.(`[bridge] 采纳知识：${result.entry.question.slice(0, 40)}`);
          send({ type: 'knowledge.added', requestId, entry: result.entry });
          return;
        }

        case 'knowledge.remove': {
          const result = assistant.removeKnowledge(message.id);
          if (result.error) {
            send({ type: 'error', requestId, code: 'knowledge-failed', message: result.error });
            return;
          }
          send({ type: 'knowledge.removed', requestId, removed: result.removed });
          return;
        }

        case 'session.open': {
          const target = message.target;
          const problem = validateTarget(target);
          if (problem) {
            send({ type: 'error', requestId, code: 'invalid-target', message: problem });
            return;
          }
          await teardown(context);
          const session = new DeviceSession({ target, store, emit: send });
          context.session = session;
          const result = await session.open();
          send({
            type: 'session.opened',
            requestId,
            sessionId: result.sessionId,
            target,
            detail: describeTarget(target),
          });
          return;
        }

        case 'session.close':
          await teardown(context);
          send({ type: 'session.closed', requestId });
          return;

        case 'command': {
          const session = context.session;
          if (!session) {
            send({ type: 'error', requestId, code: 'no-session', message: '当前没有已打开的设备链路' });
            return;
          }
          const command = message.command;
          const problem = validateCommand(command);
          if (problem) {
            send({ type: 'error', requestId, code: 'invalid-command', message: problem });
            return;
          }
          await session.writeCommand(command);
          send({ type: 'command.sent', requestId, commandRequestId: command.requestId });
          return;
        }

        case 'record.start': {
          const session = context.session;
          if (!session) {
            send({ type: 'error', requestId, code: 'no-session', message: '请先连接设备再开始录制' });
            return;
          }
          const label = typeof message.label === 'string' && message.label.trim() ? message.label.trim().slice(0, 120) : '未命名录制';
          const result = session.startRecording(label);
          send({ type: 'record.started', requestId, ...result });
          return;
        }

        case 'record.stop': {
          const session = context.session;
          if (!session?.recording) {
            send({ type: 'error', requestId, code: 'no-recording', message: '当前没有进行中的录制' });
            return;
          }
          const result = await session.stopRecording();
          send({ type: 'record.stopped', requestId, ...result, dbPath: databaseFile });
          return;
        }

        case 'recordings.list':
          send({ type: 'recordings', requestId, recordings: store.listRecordings(Number.isInteger(message.limit) ? message.limit : 50) });
          return;

        case 'bookmark.add': {
          const recordingId = message.recordingId;
          if (typeof recordingId !== 'string' || !store.getRecording(recordingId)) {
            send({ type: 'error', requestId, code: 'unknown-recording', message: '找不到该录制' });
            return;
          }
          if (!Number.isFinite(message.ts)) {
            send({ type: 'error', requestId, code: 'invalid-ts', message: '书签时间戳无效' });
            return;
          }
          const label = typeof message.label === 'string' && message.label.trim() ? message.label.trim().slice(0, 80) : '书签';
          const bookmark = store.addBookmark(recordingId, { ts: message.ts, label });
          send({ type: 'bookmark.added', requestId, bookmark });
          return;
        }

        case 'bookmarks.list':
          send({ type: 'bookmarks', requestId, bookmarks: store.listBookmarks(message.recordingId) });
          return;

        case 'replay.open': {
          if (typeof message.recordingId !== 'string') {
            send({ type: 'error', requestId, code: 'invalid-recording', message: '缺少录制 ID' });
            return;
          }
          await teardown(context);
          const replayer = new Replayer({ store, emit: send });
          context.replayer = replayer;
          const result = replayer.open({ recordingId: message.recordingId, rate: message.rate, requestId });
          return result;
        }

        case 'replay.control': {
          const replayer = context.replayer;
          if (!replayer) {
            send({ type: 'error', requestId, code: 'no-replay', message: '当前没有回放会话' });
            return;
          }
          switch (message.action) {
            case 'pause': replayer.pause(); break;
            case 'resume': replayer.resume(); break;
            case 'rate': replayer.setRate(message.value); break;
            case 'seek': replayer.seek({ ts: message.value }); break;
            case 'stop':
              replayer.close();
              context.replayer = null;
              send({ type: 'replay.state', state: 'stopped' });
              send({ type: 'state', state: 'disconnected', detail: '回放已停止' });
              break;
            default:
              send({ type: 'error', requestId, code: 'invalid-action', message: `未知回放操作：${message.action}` });
          }
          return;
        }

        default:
          send({ type: 'error', requestId, code: 'unknown-type', message: `未知消息类型：${message.type}` });
      }
    } catch (error) {
      send({ type: 'error', requestId, code: 'internal', message: error instanceof Error ? error.message : String(error) });
    }
  }

  async function teardown(context) {
    context.debug?.stop();
    context.debug = null;
    if (context.replayer) {
      context.replayer.close();
      context.replayer = null;
    }
    if (context.session) {
      const session = context.session;
      context.session = null;
      await session.close();
    }
  }

  async function close() {
    await new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      for (const client of server.clients) client.terminate();
      server.close(() => resolve());
    });
    server = null;
    store?.close();
    store = null;
  }

  return {
    start,
    close,
    get port() { return actualPort; },
    get dbPath() { return databaseFile; },
    get store() { return store; },
  };
}

function validateCommand(command) {
  if (!command || typeof command !== 'object') return '命令必须是对象';
  if (typeof command.type !== 'string' || command.type.length === 0) return '命令缺少 type';
  if (typeof command.requestId !== 'string' || command.requestId.length === 0) return '命令缺少 requestId';
  if (!command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) return '命令 payload 必须是对象';
  for (const [key, value] of Object.entries(command.payload)) {
    if (typeof value === 'number' && !Number.isFinite(value)) return `payload.${key} 不是有限数值`;
    if (typeof value !== 'number' && typeof value !== 'string') return `payload.${key} 类型不受支持`;
  }
  return null;
}
