import { describeBuildTools, detectBuildTools, resolveBuildPlan } from './builder.mjs';
import { describeDebugTools, detectDebugTools, resolveDebugPlan } from './debugger.mjs';
import { describeFlashTools, detectFlashTools } from './flasher.mjs';
import { loadSvd, summarizeSvd } from './svd.mjs';
import { listDebugProbes, listMcuTargets } from './targets.mjs';
import { listSerialPorts } from './transports/serial.mjs';

/**
 * 对话可调用的只读工具。
 *
 * 只做「看」，不做「动」：列文件、读文本、查工具链、查 SVD、列串口。
 * 烧录、暂停/单步、改参数这类会产生副作用的操作不在这里，
 * 等有了「先确认再执行」的流程之后另行开放。
 * 所有结果都截断，避免把整份工程塞进模型上下文。
 */
const MAX_FILE_CHARS = 4000;
const MAX_FILES = 60;

const TOOLS = [
  {
    name: 'list_project_files',
    description: '列出项目内的文本文件（最多 60 个）。用来确认工程里有哪些源码与配置。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '可选，只保留路径里包含该关键词的文件' },
      },
    },
  },
  {
    name: 'read_project_file',
    description: '读取项目内一个文本文件的片段（最多 4000 字符）。只读，不会修改文件。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '项目内相对路径，例如 firmware/main.c' },
        startLine: { type: 'number', description: '可选，从第几行开始（从 1 计数）' },
        lineCount: { type: 'number', description: '可选，读多少行，默认 200' },
      },
      required: ['path'],
    },
  },
  {
    name: 'toolchain_status',
    description: '查看本机编译、烧录、调试工具链是否就绪，以及当前主控/探针配置。不会启动任何工具。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'svd_summary',
    description: '查看当前 SVD 描述的设备与外设；给 peripheral 时返回该外设的寄存器与位域名（不含实时值）。',
    parameters: {
      type: 'object',
      properties: {
        peripheral: { type: 'string', description: '可选，外设名，例如 GPIOA' },
      },
    },
  },
  {
    name: 'list_serial_ports',
    description: '列出本机串口及其提示信息，用于判断板子接在哪个 COM 口。',
    parameters: { type: 'object', properties: {} },
  },
];

function fileSlice(content, startLine, lineCount) {
  const lines = String(content ?? '').split(/\r?\n/);
  const start = Number.isInteger(Number(startLine)) && Number(startLine) > 0 ? Number(startLine) - 1 : 0;
  const count = Number.isInteger(Number(lineCount)) && Number(lineCount) > 0 ? Math.min(Number(lineCount), 400) : 200;
  const slice = lines.slice(start, start + count).join('\n');
  return {
    totalLines: lines.length,
    from: start + 1,
    to: Math.min(lines.length, start + count),
    content: slice.length > MAX_FILE_CHARS ? `${slice.slice(0, MAX_FILE_CHARS)}\n…（已截断）` : slice,
  };
}

/**
 * @param {{ workspace: { root: string, listFiles: Function, readFile: Function }, projectRoot?: string }} options
 */
export function createReadOnlyTools({ workspace, projectRoot } = {}) {
  const root = projectRoot ?? workspace?.root ?? process.cwd();
  const tools = new Map();

  tools.set('list_project_files', async (args = {}) => {
    const keyword = String(args.keyword ?? '').trim().toLowerCase();
    const listed = workspace?.listFiles?.() ?? { files: [], truncated: false };
    const files = (listed.files ?? [])
      .filter((file) => !keyword || String(file.path).toLowerCase().includes(keyword))
      .slice(0, MAX_FILES)
      .map((file) => file.path);
    return {
      root,
      count: files.length,
      truncated: Boolean(listed.truncated) || (listed.files?.length ?? 0) > files.length,
      files,
    };
  });

  tools.set('read_project_file', async (args = {}) => {
    const requested = String(args.path ?? '').trim();
    if (!requested) return { error: '缺少 path，例如 firmware/main.c' };
    const result = workspace?.readFile?.(requested);
    if (!result || result.error) return { error: result?.error ?? '读不到文件' };
    return { path: result.path, ...fileSlice(result.content, args.startLine, args.lineCount) };
  });

  tools.set('toolchain_status', async () => {
    const [buildTools, flashTools, debugTools] = await Promise.all([detectBuildTools(), detectFlashTools(), detectDebugTools()]);
    const plan = resolveDebugPlan(root);
    const buildPlan = resolveBuildPlan(root);
    return {
      projectRoot: root,
      build: { ready: buildTools.length > 0, summary: describeBuildTools(buildTools), command: buildPlan.error ?? `${buildPlan.command ?? ''} ${(buildPlan.args ?? []).join(' ')}`.trim() },
      flash: { ready: flashTools.length > 0, summary: describeFlashTools(flashTools, { target: plan.target, probe: plan.probe }) },
      debug: {
        ready: Boolean(debugTools.gdb) && (plan.mode === 'gdb-server' || Boolean(debugTools.openocd)),
        summary: describeDebugTools(debugTools, { mode: plan.mode }),
      },
      target: {
        current: plan.target,
        label: plan.targetLabel,
        probe: plan.probe,
        openocdArgs: plan.openocdArgs,
        gdbTarget: plan.gdbTarget,
        error: plan.error || '',
      },
      availableTargets: listMcuTargets(),
      availableProbes: listDebugProbes(),
    };
  });

  tools.set('svd_summary', async (args = {}) => {
    const loaded = loadSvd(root);
    if (loaded.error) return { error: loaded.error };
    const summary = summarizeSvd(loaded, loaded.file);
    const wanted = String(args.peripheral ?? '').trim();
    if (!wanted) return { ...summary, hint: '给 peripheral 参数可以查看单个外设的寄存器与位域' };
    const peripheral = loaded.peripherals.find((item) => item.name.toLowerCase() === wanted.toLowerCase());
    if (!peripheral) return { error: `SVD 里没有外设「${wanted}」`, peripherals: summary.peripherals.map((item) => item.name) };
    return {
      file: loaded.file,
      device: loaded.device,
      peripheral: {
        name: peripheral.name,
        baseAddress: `0x${peripheral.baseAddress.toString(16)}`,
        description: peripheral.description,
        registers: peripheral.registers.map((register) => ({
          name: register.name,
          addressOffset: `0x${register.addressOffset.toString(16)}`,
          size: register.size,
          access: register.access,
          fields: register.fields.map((field) => ({
            name: field.name,
            offset: field.offset,
            width: field.width,
            values: field.enumeratedValues?.map((item) => `${item.value}=${item.name}`) ?? [],
          })),
        })),
      },
    };
  });

  tools.set('list_serial_ports', async () => {
    const ports = await listSerialPorts();
    return { count: ports.length, ports: ports.map((port) => ({ path: port.path, hint: port.hint })) };
  });

  return {
    specs: TOOLS.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })),
    names: TOOLS.map((tool) => tool.name),
    async run(name, args) {
      const handler = tools.get(String(name ?? ''));
      if (!handler) return { error: `未知或不允许的工具：${name}` };
      try {
        return await handler(args && typeof args === 'object' ? args : {});
      } catch (error) {
        return { error: `工具执行失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}
