#!/usr/bin/env node
/**
 * EmbedLens 硬件桥端到端验证。
 *
 * 用一个 TCP 假设备模拟 STM32 遥测固件（20 Hz 数据帧 + 参数确认），
 * 真实经过「桥 → 套接字/串口 → 记录库 → 回放」整条路径，验证：
 *  1. 桥独占链路，控制协议可用；2. 断线自动重连；3. SQLite 录制与回放；4. 书签。
 *
 * 用法：
 *   node bridge/verify.mjs                      # 全自动验证（无需硬件）
 *   node bridge/verify.mjs --serial-probe COM4  # 额外探测真实串口/蓝牙串口能否打开
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { FakeDevice, buildFrame } from './fake-device.mjs';
import { createBridgeServer } from './server.mjs';

const options = parseArguments(process.argv.slice(2));
const results = [];

function parseArguments(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--serial-probe') parsed.serialProbe = argv[++index];
  }
  return parsed;
}

function record(name, detail) {
  results.push({ name, detail });
  console.log(`  PASS  ${name}${detail ? ` · ${detail}` : ''}`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  console.log('EmbedLens 硬件桥验证\n');
  const directory = mkdtempSync(path.join(tmpdir(), 'embedlens-verify-'));
  const dbPath = path.join(directory, 'recordings.db');
  const url = (port) => `ws://127.0.0.1:${port}/control`;

  const projectDir = path.join(directory, 'project');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(path.join(projectDir, 'main.c'), 'int main(void) {\n  return 0;\n}\n');
  writeFileSync(
    path.join(projectDir, 'embedlens.build.json'),
    JSON.stringify({ command: 'node', args: ['-e', 'console.log("main.c:2:1: error: verify build failure"); process.exit(1)'] }),
  );

  const device = new FakeDevice();
  await device.start(0);
  record('假设备已启动', `TCP 127.0.0.1:${device.port} · 20 Hz 遥测`);

  const bridge = createBridgeServer({ port: 0, dbPath, projectRoot: projectDir, logger: { info() {}, warn() {} } });
  const info = await bridge.start();
  record('硬件桥已启动', `ws://127.0.0.1:${info.port}/control`);

  const client = await handshake(url(info.port));
  assert.equal(client.welcome.protocol, 'bridge/1');
  assert.ok(client.welcome.capabilities.includes('record') && client.welcome.capabilities.includes('replay'));
  assert.ok(client.welcome.capabilities.includes('flash'), '桥能力列表缺少 flash');
  record('控制协议握手', `bridge/1 · ${client.welcome.capabilities.join('/')}`);

  const portsPromise = client.waitFor((message) => message.type === 'ports');
  client.send({ type: 'ports.list', requestId: 'ports-1' });
  const ports = await portsPromise;
  assert.ok(Array.isArray(ports.ports));
  const bluetoothPorts = ports.ports.filter((port) => port.kind === 'bluetooth');
  record('串口枚举', `${ports.ports.length} 个端口 · 蓝牙经典 ${bluetoothPorts.length} 个${bluetoothPorts[0] ? `（${bluetoothPorts[0].path}）` : ''}`);

  const flashToolsPromise = client.waitFor((message) => message.type === 'flash.tools', 20000);
  client.send({ type: 'flash.tools', requestId: 'flash-tools-1' });
  const flashTools = await flashToolsPromise;
  assert.ok(Array.isArray(flashTools.tools));
  assert.equal(typeof flashTools.summary, 'string');
  record('烧录工具探测', flashTools.tools.length > 0
    ? flashTools.tools.map((tool) => `${tool.id}（${tool.version}）`).join(' · ')
    : `本机未安装 st-flash / OpenOCD，返回安装提示：${flashTools.summary.slice(0, 60)}…`);

  const flashGuardPromise = client.waitFor((message) => message.type === 'flash.done', 20000);
  client.send({ type: 'flash.write', requestId: 'flash-guard-1', file: '', address: '0x08000000' });
  const flashGuard = await flashGuardPromise;
  assert.equal(flashGuard.ok, false);
  assert.match(flashGuard.error, /固件|路径/);
  record('烧录参数前置校验', flashGuard.error);

  const flashAddressPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'flash-bad-1', 8000);
  client.send({ type: 'flash.write', requestId: 'flash-bad-1', file: 'firmware.bin', address: 'not-an-address' });
  const flashAddressError = await flashAddressPromise;
  assert.equal(flashAddressError.code, 'invalid-address');
  record('烧录地址格式校验', flashAddressError.message);

  const treePromise = client.waitFor((message) => message.type === 'project.tree', 8000);
  client.send({ type: 'project.tree', requestId: 'tree-1' });
  const tree = await treePromise;
  assert.equal(tree.root, projectDir);
  assert.ok(tree.files.some((file) => file.path === 'main.c'), '项目文件树缺少 main.c');
  record('项目文件树', `${tree.files.length} 个文本文件 · ${tree.root}`);

  const readPromise = client.waitFor((message) => message.type === 'file.content', 8000);
  client.send({ type: 'file.read', requestId: 'read-1', path: 'main.c' });
  const sourceFile = await readPromise;
  assert.match(sourceFile.content, /int main/);
  record('读取源文件', `${sourceFile.path} · ${sourceFile.size} 字节`);

  const writePromise = client.waitFor((message) => message.type === 'file.written', 8000);
  client.send({ type: 'file.write', requestId: 'write-1', path: 'main.c', content: 'int main(void) {\n  return 1;\n}\n', reason: '验证面板写入与备份' });
  const written = await writePromise;
  assert.equal(written.entry.added, 1);
  assert.equal(written.entry.removed, 1);
  assert.ok(written.backup && existsSync(path.join(projectDir, written.backup)), '写入没有生成备份');
  assert.match(readFileSync(path.join(projectDir, 'main.c'), 'utf8'), /return 1;/);
  record('面板写入源文件', `+${written.entry.added}/-${written.entry.removed} · 备份 ${written.backup}`);

  const guardPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'write-guard-1', 8000);
  client.send({ type: 'file.write', requestId: 'write-guard-1', path: 'main.c', content: 'x', reason: '' });
  const guard = await guardPromise;
  assert.equal(guard.code, 'file-write-failed');
  record('写入必须填写原因', guard.message);

  const logPromise = client.waitFor((message) => message.type === 'changelog', 8000);
  client.send({ type: 'changelog.list', requestId: 'log-1' });
  const changeLog = await logPromise;
  assert.equal(changeLog.entries[0].reason, '验证面板写入与备份');
  record('变更记录', `${changeLog.entries.length} 条 · 最新 ${changeLog.entries[0].path}`);

  const gitPromise = client.waitFor((message) => message.type === 'git.summary', 12000);
  client.send({ type: 'git.summary', requestId: 'git-1' });
  const gitSummary = await gitPromise;
  assert.equal(typeof gitSummary.available, 'boolean');
  record('仓库改动摘要', gitSummary.available ? `${gitSummary.branch} · ${gitSummary.entries.length} 个改动文件` : `不可用：${gitSummary.detail}`);

  const llmPromise = client.waitFor((message) => message.type === 'llm.status', 8000);
  client.send({ type: 'llm.status', requestId: 'llm-1' });
  const llm = await llmPromise;
  assert.equal(typeof llm.configured, 'boolean');
  assert.ok(Array.isArray(llm.tools) && llm.tools.length === 5, '只读工具表没有随状态暴露');
  record('对话模型状态', `${llm.configured ? `已配置 ${llm.model}` : '未配置（面板会提示需要设置的环境变量）'} · 只读工具 ${llm.tools.length} 个`);

  if (!llm.configured) {
    const chatGuardPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'chat-1', 8000);
    client.send({ type: 'chat.complete', requestId: 'chat-1', thread: 'side', messages: [{ role: 'user', content: '在吗' }] });
    const chatGuard = await chatGuardPromise;
    assert.equal(chatGuard.code, 'chat-failed');
    record('未配置模型时的对话拦截', chatGuard.message.slice(0, 48));
  } else {
    record('未配置模型时的对话拦截', '跳过：本机已配置模型，避免验证脚本消耗额度');
  }

  const adoptPromise = client.waitFor((message) => message.type === 'knowledge.added', 8000);
  client.send({ type: 'knowledge.add', requestId: 'kn-1', question: '验证：编码器 A/B 相为什么错开', answer: '为了同时判断方向与速度。', thread: 'side', tags: ['编码器'] });
  const adopted = await adoptPromise;
  assert.ok(adopted.entry.id);
  const knowledgePromise = client.waitFor((message) => message.type === 'knowledge', 8000);
  client.send({ type: 'knowledge.list', requestId: 'kn-2' });
  const knowledge = await knowledgePromise;
  assert.equal(knowledge.root, projectDir);
  assert.ok(knowledge.entries.some((entry) => entry.id === adopted.entry.id), '采纳的知识没有落盘');
  record('旁对话采纳为知识条目', `${knowledge.entries.length} 条 · ${adopted.entry.question.slice(0, 24)}`);

  const dropPromise = client.waitFor((message) => message.type === 'knowledge.removed', 8000);
  client.send({ type: 'knowledge.remove', requestId: 'kn-3', id: adopted.entry.id });
  const dropped = await dropPromise;
  assert.equal(dropped.removed, 1);
  record('删除知识条目', `removed ${dropped.removed}`);

  const buildToolsPromise = client.waitFor((message) => message.type === 'build.tools', 20000);
  client.send({ type: 'build.tools', requestId: 'build-tools-1' });
  const buildTools = await buildToolsPromise;
  assert.equal(buildTools.plan.source, 'embedlens.build.json');
  assert.equal(buildTools.plan.command, 'node');
  record('编译配置', `${buildTools.plan.source} · ${buildTools.plan.command} · 本机工具 ${buildTools.tools.length} 个`);

  const buildDonePromise = client.waitFor((message) => message.type === 'build.done', 60000);
  client.send({ type: 'build.run', requestId: 'build-1' });
  const buildDone = await buildDonePromise;
  const buildLogs = client.received.filter((message) => message.type === 'build.log').map((message) => message.line);
  assert.ok(buildLogs.length >= 2, `编译日志过少：${buildLogs.length} 行`);
  assert.equal(buildDone.ok, false);
  assert.equal(buildDone.exitCode, 1);
  assert.equal(buildDone.errors[0].line, 2);
  record('面板内编译', `${buildLogs.length} 行日志 · ${buildDone.errors.length} 条可跳转错误`);

  const debugToolsPromise = client.waitFor((message) => message.type === 'debug.tools', 20000);
  client.send({ type: 'debug.tools', requestId: 'debug-tools-1' });
  const debugTools = await debugToolsPromise;
  assert.ok('openocd' in debugTools.tools && 'gdb' in debugTools.tools, '调试工具探测缺少字段');
  assert.equal(debugTools.plan.gdbPort, 3333);
  assert.equal(debugTools.plan.rtt.port, 9090);
  assert.equal(debugTools.plan.rtt.telnetPort, 4444);
  record('调试工具探测', debugTools.summary.slice(0, 64));

  // 主控/探针：默认 STM32F1 + ST-Link，切换后参数与默认写入地址必须跟着变。
  const targetsPromise = client.waitFor((message) => message.type === 'debug.targets', 8000);
  client.send({ type: 'debug.targets', requestId: 'debug-targets-1' });
  const targetList = await targetsPromise;
  assert.ok(Array.isArray(targetList.targets) && targetList.targets.length >= 4, '主控列表为空');
  assert.ok(Array.isArray(targetList.probes) && targetList.probes.length >= 3, '探针列表为空');
  assert.equal(targetList.plan.target, 'stm32f1');
  assert.ok(targetList.plan.openocdArgs.includes('target/stm32f1x.cfg'));
  record('主控/探针注册表', `${targetList.targets.length} 个主控 · ${targetList.probes.length} 个探针 · ${targetList.plan.targetLabel} + ${targetList.plan.probeLabel}`);

  const switchPromise = client.waitFor((message) => message.type === 'debug.target', 8000);
  client.send({ type: 'debug.target', requestId: 'debug-target-1', target: 'esp32s3', probe: 'esp-usb-jtag' });
  const switched = await switchPromise;
  assert.equal(switched.plan.target, 'esp32s3');
  assert.ok(switched.plan.openocdArgs.includes('target/esp32s3.cfg'), '切换主控后 OpenOCD 参数没变');
  assert.equal(switched.plan.flashAddress, '0x0');
  assert.ok(existsSync(path.join(projectDir, 'embedlens.debug.json')), '切换主控没有写入 embedlens.debug.json');
  record('切换主控并写入配置', `${switched.plan.source} · ${switched.plan.openocdArgs.join(' ')}`);

  const badTargetPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-target-2', 8000);
  client.send({ type: 'debug.target', requestId: 'debug-target-2', target: 'nope-9000', probe: 'stlink' });
  const badTarget = await badTargetPromise;
  assert.equal(badTarget.code, 'invalid-target');
  record('非法主控被拦住', badTarget.message.slice(0, 60));

  const switchBackPromise = client.waitFor((message) => message.type === 'debug.target', 8000);
  client.send({ type: 'debug.target', requestId: 'debug-target-3', target: 'stm32f1', probe: 'stlink' });
  const restored = await switchBackPromise;
  assert.equal(restored.plan.target, 'stm32f1');
  record('切回 STM32F1', restored.plan.source);

  if (!debugTools.tools.openocd || !debugTools.tools.gdb) {
    const debugGuardPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-1', 25000);
    client.send({ type: 'debug.start', requestId: 'debug-1' });
    const debugGuard = await debugGuardPromise;
    assert.equal(debugGuard.code, 'debug-start-failed');
    assert.match(debugGuard.message, /调试工具不完整/);
    record('调试工具缺失时的启动拦截', debugGuard.message.slice(0, 52));
  } else {
    record('调试工具缺失时的启动拦截', '跳过：本机已装 OpenOCD 与 GDB，避免验证脚本去连真实探针');
  }

  const noDebugPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-2', 8000);
  client.send({ type: 'debug.registers', requestId: 'debug-2' });
  const noDebug = await noDebugPromise;
  assert.equal(noDebug.code, 'no-debug');
  record('未启动会话时读寄存器的拦截', noDebug.message);

  const noDebugBreakpointPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-bp-1', 8000);
  client.send({ type: 'debug.breakpoints', requestId: 'debug-bp-1' });
  const noDebugBreakpoint = await noDebugBreakpointPromise;
  assert.equal(noDebugBreakpoint.code, 'no-debug');
  record('未启动会话时断点的拦截', noDebugBreakpoint.message);

  const noDebugRttPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-rtt-1', 8000);
  client.send({ type: 'debug.rtt.start', requestId: 'debug-rtt-1', port: 9090 });
  const noDebugRtt = await noDebugRttPromise;
  assert.equal(noDebugRtt.code, 'no-debug');
  record('未启动会话时 RTT 的拦截', noDebugRtt.message);

  const noDebugStepPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'debug-step-1', 8000);
  client.send({ type: 'debug.step', requestId: 'debug-step-1', action: 'next' });
  const noDebugStep = await noDebugStepPromise;
  assert.equal(noDebugStep.code, 'no-debug');
  record('未启动会话时单步与监视点的拦截', noDebugStep.message);

  // SVD：没有文件时给出指引；放入文件后能列出外设；读外设仍要求调试会话。
  const svdMissingPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'svd-1', 8000);
  client.send({ type: 'debug.svd', requestId: 'svd-1' });
  const svdMissing = await svdMissingPromise;
  assert.equal(svdMissing.code, 'svd-unavailable');
  record('缺少 SVD 时的指引', svdMissing.message.slice(0, 60));

  writeFileSync(path.join(projectDir, 'device.svd'), `<?xml version="1.0"?>
<device><name>VerifySTM32</name><peripherals>
  <peripheral><name>GPIOA</name><baseAddress>0x40010800</baseAddress><registers>
    <register><name>ODR</name><addressOffset>0x0C</addressOffset><fields>
      <field><name>OUT0</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth></field>
    </fields></register>
  </registers></peripheral>
</peripherals></device>`);
  const svdPromise = client.waitFor((message) => message.type === 'debug.svd', 8000);
  client.send({ type: 'debug.svd', requestId: 'svd-2' });
  const svd = await svdPromise;
  assert.ok(Array.isArray(svd.peripherals) && svd.peripherals.length === 1, 'SVD 外设列表不正确');
  assert.equal(svd.peripherals[0].name, 'GPIOA');
  assert.equal(svd.peripherals[0].baseAddress, '0x40010800');
  record('SVD 外设摘要', `${svd.summary} · ${svd.peripherals[0].name} ${svd.peripherals[0].registerCount} 个寄存器`);

  const svdReadPromise = client.waitFor((message) => message.type === 'error' && message.requestId === 'svd-3', 8000);
  client.send({ type: 'debug.peripheral', requestId: 'svd-3', name: 'GPIOA' });
  const svdRead = await svdReadPromise;
  assert.equal(svdRead.code, 'no-debug');
  record('未启动会话时读外设的拦截', svdRead.message);


  const openedPromise = client.waitFor((message) => message.type === 'session.opened');
  const connectedPromise = client.waitFor((message) => message.type === 'state' && message.state === 'connected');
  client.send({ type: 'session.open', requestId: 'open-1', target: { kind: 'tcp', host: '127.0.0.1', port: device.port } });
  const opened = await openedPromise;
  await connectedPromise;
  assert.equal(opened.target.kind, 'tcp');
  record('建立设备会话', opened.detail);

  const lines = await collectLines(client, 800);
  const frames = lines.map((line) => JSON.parse(line.data)).filter((frame) => frame.type === 'telemetry');
  assert.ok(frames.length >= 8, `0.8 秒内只收到 ${frames.length} 帧`);
  assert.equal(frames[0].protocol, 'embedlens/1');
  record('实时遥测转发', `${lines.length} 行 / 0.8 s · 序列 #${frames.at(-1).sequence}`);

  const ackPromise = client.waitFor((message) => message.type === 'line' && message.data.includes('parameter.ack'));
  client.send({
    type: 'command',
    requestId: 'cmd-1',
    command: { type: 'parameter.set', requestId: 'req-verify', payload: { kp: 2.1, ki: 0.1, kd: 0.3, targetSpeed: 0.7 } },
  });
  const ack = JSON.parse((await ackPromise).data);
  assert.equal(ack.requestId, 'req-verify');
  assert.equal(ack.applied.kp, 2.1);
  record('参数命令与设备确认', `requestId ${ack.requestId} · applied ${JSON.stringify(ack.applied)}`);

  const startedPromise = client.waitFor((message) => message.type === 'record.started');
  client.send({ type: 'record.start', requestId: 'rec-1', label: '验证录制' });
  const started = await startedPromise;
  const recordedAckPromise = client.waitFor((message) => message.type === 'line' && message.data.includes('req-recorded'));
  client.send({
    type: 'command',
    requestId: 'cmd-2',
    command: { type: 'parameter.set', requestId: 'req-recorded', payload: { targetSpeed: 0.6 } },
  });
  await recordedAckPromise;
  await delay(1100);
  const stoppedPromise = client.waitFor((message) => message.type === 'record.stopped');
  client.send({ type: 'record.stop', requestId: 'rec-2' });
  const stopped = await stoppedPromise;
  assert.ok(stopped.frameCount >= 15, `录制帧数过少：${stopped.frameCount}`);
  assert.ok(existsSync(dbPath) && statSync(dbPath).size > 0, '记录库文件未落盘');
  record('录制入库', `${stopped.frameCount} 帧 · ${(statSync(dbPath).size / 1024).toFixed(1)} KB · ${dbPath}`);

  const listPromise = client.waitFor((message) => message.type === 'recordings');
  client.send({ type: 'recordings.list', requestId: 'list-1' });
  const listed = await listPromise;
  const recording = listed.recordings.find((item) => item.id === started.recordingId);
  assert.ok(recording, '录制列表中没有刚完成的录制');
  assert.ok(recording.deviceId, '录制未记录设备 ID');
  record('录制列表', `${listed.recordings.length} 条 · ${recording.deviceId} · ${recording.frameCount} 帧`);

  const bookmarkPromise = client.waitFor((message) => message.type === 'bookmark.added');
  client.send({ type: 'bookmark.add', requestId: 'bm-1', recordingId: recording.id, ts: recording.startedAt + 500, label: '速度突变' });
  const bookmark = await bookmarkPromise;
  assert.ok(bookmark.bookmark.id > 0);
  record('书签写入', `#${bookmark.bookmark.id} ${bookmark.bookmark.label}`);

  const replayClient = await handshake(url(info.port));
  const replayOpenPromise = replayClient.waitFor((message) => message.type === 'replay.opened');
  replayClient.send({ type: 'replay.open', requestId: 'replay-1', recordingId: recording.id, rate: 8 });
  const replay = await replayOpenPromise;
  assert.equal(replay.frameCount, recording.frameCount);
  assert.ok(replay.commands.length >= 1, '回放没有带出命令记录');
  assert.ok(replay.commands.some((command) => command.requestId === 'req-recorded'), '回放命令记录与录制不一致');
  assert.ok(replay.bookmarks.length >= 1, '回放没有带出书签');

  const replayed = [];
  replayClient.onLine = (message) => replayed.push(message.data);
  await replayClient.waitFor((message) => message.type === 'replay.state' && message.state === 'finished', 15000);
  assert.equal(replayed.length, recording.frameCount, `回放帧数不一致：${replayed.length} ≠ ${recording.frameCount}`);
  assert.ok(replayed.every((line) => JSON.parse(line).protocol === 'embedlens/1'));
  record('录制回放', `8× 倍速重放 ${replayed.length} 帧 · 命令与书签随录制恢复`);
  replayClient.close();

  const liveClient = await handshake(url(info.port));
  const reopenPromise = liveClient.waitFor((message) => message.type === 'session.opened');
  liveClient.send({ type: 'session.open', requestId: 'open-2', target: { kind: 'tcp', host: '127.0.0.1', port: device.port } });
  await reopenPromise;
  const beforeDrop = await collectLines(liveClient, 400);
  assert.ok(beforeDrop.length >= 5, `断线前仅收到 ${beforeDrop.length} 行`);

  const connectingPromise = liveClient.waitFor((message) => message.type === 'state' && message.state === 'connecting', 6000);
  await device.stop();
  const reconnectState = await connectingPromise;
  assert.match(reconnectState.detail, /重连/);
  record('断线检测', reconnectState.detail);

  await device.start(device.port);
  await liveClient.waitFor((message) => message.type === 'state' && message.state === 'connected', 12000);
  const resumed = await collectLines(liveClient, 700);
  assert.ok(resumed.length >= 6, `重连后仅收到 ${resumed.length} 行`);
  record('自动重连并恢复遥测', `${resumed.length} 行 / 0.7 s`);

  liveClient.close();
  await delay(120);
  client.close();

  await verifyUdp(url(info.port));

  await bridge.close();
  record('桥与记录库已关闭');

  if (options.serialProbe) await probeSerialPort(url(info.port), options.serialProbe);

  console.log(`\n全部 ${results.length} 项检查通过。`);
}

/** UDP 无连接：桥绑定本地端口收包，设备把遥测发到该端口，命令再回发到设备端口。 */
async function verifyUdp(bridgeUrl) {
  const dgram = await import('node:dgram');
  const socket = dgram.createSocket('udp4');
  const parameters = { kp: 1.8, ki: 0.08, kd: 0.32, targetSpeed: 0.65 };
  const limitsByKey = { kp: [0, 5], ki: [0, 2], kd: [0, 2], targetSpeed: [0.1, 1.2] };
  let sender = null;
  let sequence = 0;

  socket.on('message', (buffer, rinfo) => {
    sender = rinfo;
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let command;
      try {
        command = JSON.parse(line);
      } catch {
        continue;
      }
      if (command?.type !== 'parameter.set') continue;
      const applied = {};
      const rejected = [];
      for (const [key, value] of Object.entries(command.payload ?? {})) {
        const limits = limitsByKey[key];
        if (!limits || typeof value !== 'number') {
          rejected.push({ key, reason: 'unknown-or-invalid' });
          continue;
        }
        const clamped = Math.min(limits[1], Math.max(limits[0], value));
        parameters[key] = clamped;
        applied[key] = clamped;
      }
      socket.send(
        `${JSON.stringify({ protocol: 'embedlens/1', type: 'parameter.ack', requestId: command.requestId, applied, rejected })}\n`,
        sender.port,
        sender.address,
      );
    }
  });

  const devicePort = await new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve(socket.address().port)));
  const localPort = await freeUdpPort(dgram);
  const timer = setInterval(() => {
    sequence += 1;
    socket.send(`${JSON.stringify(buildFrame(sequence, parameters))}\n`, localPort, '127.0.0.1');
  }, 50);

  const client = await handshake(bridgeUrl);
  try {
    const openedPromise = client.waitFor((message) => message.type === 'session.opened');
    const connectedPromise = client.waitFor((message) => message.type === 'state' && message.state === 'connected');
    client.send({ type: 'session.open', requestId: 'udp-1', target: { kind: 'udp', host: '127.0.0.1', port: devicePort, localPort } });
    await openedPromise;
    await connectedPromise;
    const received = await collectLines(client, 800);
    assert.ok(received.length >= 6, `UDP 链路只收到 ${received.length} 行`);
    record('UDP 遥测链路', `本地 ${localPort} ← 设备 ${devicePort} · ${received.length} 行 / 0.8 s`);

    const ackPromise = client.waitFor((message) => message.type === 'line' && message.data.includes('parameter.ack'));
    client.send({
      type: 'command',
      requestId: 'udp-cmd',
      command: { type: 'parameter.set', requestId: 'req-udp', payload: { kp: 3 } },
    });
    const ack = JSON.parse((await ackPromise).data);
    assert.equal(ack.applied.kp, 3);
    record('UDP 命令与确认', `requestId ${ack.requestId}`);
  } finally {
    clearInterval(timer);
    client.close();
    socket.close();
    await delay(80);
  }
}

function freeUdpPort(dgram) {
  return new Promise((resolve) => {
    const probe = dgram.createSocket('udp4');
    probe.bind(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function probeSerialPort(url, portPath) {
  console.log('\n真实串口探测（只读，不写入设备）');
  const bridge = createBridgeServer({ port: 0, dbPath: path.join(tmpdir(), 'embedlens-probe', 'probe.db'), logger: { info() {}, warn() {} } });
  const info = await bridge.start();
  const client = await handshake(`ws://127.0.0.1:${info.port}/control`);
  const openedPromise = client.waitFor((message) => message.type === 'session.opened' || message.type === 'error', 20000);
  client.send({ type: 'session.open', requestId: 'serial-1', target: { kind: 'serial', path: portPath, baudRate: 115200 } });
  const opened = await openedPromise;
  if (opened.type === 'error') {
    console.log(`  INFO  串口 ${portPath} 未能打开：${opened.message}`);
  } else {
    const received = await collectLines(client, 2000);
    console.log(`  INFO  串口 ${portPath} 打开成功，2 秒内收到 ${received.length} 行${received.length > 0 ? `，首行：${received[0].data.slice(0, 120)}` : '（设备未主动发送数据）'}`);
    const closedPromise = client.waitFor((message) => message.type === 'session.closed');
    client.send({ type: 'session.close', requestId: 'serial-close' });
    await closedPromise;
  }
  client.close();
  await delay(120);
  await bridge.close();
  void url;
}

function collectLines(client, durationMs) {
  return new Promise((resolve) => {
    const collected = [];
    const listener = (message) => collected.push(message);
    client.lineListeners.add(listener);
    setTimeout(() => {
      client.lineListeners.delete(listener);
      resolve(collected);
    }, durationMs);
  });
}

function handshake(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const client = {
      socket,
      welcome: null,
      received: [],
      states: [],
      lineListeners: new Set(),
      waiters: new Set(),
      onLine: null,
      waitFor(predicate, timeoutMs = 8000) {
        return new Promise((resolveMessage, rejectMessage) => {
          const entry = {
            predicate,
            resolve: (message) => {
              clearTimeout(timer);
              client.waiters.delete(entry);
              resolveMessage(message);
            },
          };
          const timer = setTimeout(() => {
            client.waiters.delete(entry);
            const recent = client.received.slice(-6).map((item) => JSON.stringify(item).slice(0, 140)).join('\n    ');
            rejectMessage(new Error(`等待桥消息超时（最近收到：\n    ${recent || '无'}）`));
          }, timeoutMs);
          client.waiters.add(entry);
        });
      },
      send(message) {
        socket.send(JSON.stringify(message));
      },
      close() {
        socket.close();
      },
    };

    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      client.received.push(message);
      if (message.type === 'state') client.states.push(message);
      if (message.type === 'line') {
        client.lineListeners.forEach((listener) => listener(message));
        client.onLine?.(message);
      }
      for (const waiter of [...client.waiters]) {
        if (waiter.predicate(message)) waiter.resolve(message);
      }
    });
    socket.on('error', reject);
    socket.once('open', async () => {
      try {
        const welcome = client.waitFor((message) => message.type === 'welcome');
        client.send({ type: 'hello' });
        client.welcome = await welcome;
        resolve(client);
      } catch (error) {
        reject(error);
      }
    });
  });
}

run().then(() => {
  process.exit(0);
}).catch((error) => {
  console.error(`\n  FAIL  ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.stack) console.error(error.stack.split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
