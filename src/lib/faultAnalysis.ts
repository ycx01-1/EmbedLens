/**
 * Cortex-M 异常现场解读。
 *
 * 调试器只负责把寄存器读回来，这里负责把「为什么卡死」翻译成人能用的结论：
 * CFSR / HFSR 的每一位、EXC_RETURN 用的是哪个栈、IPSR 停在哪个异常，
 * 都会转成证据与排查步骤，并明确说明哪些是确定的、哪些还要现场验证。
 */
export interface FaultReport {
  stopped: boolean;
  exception: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  summary: string;
  evidence: string[];
  nextSteps: string[];
  flags: string[];
}

type RegisterMap = Record<string, string | number | undefined>;

const CFSR_FLAGS: Array<{ bit: number; code: string; title: string; step: string }> = [
  { bit: 0, code: 'MMFSR.IACCVIOL', title: '取指访问违例（执行了不允许执行的地址）', step: '看 PC 是否跳到 0xFFFFFFFx、0x00000000 或未初始化函数指针' },
  { bit: 1, code: 'MMFSR.DACCVIOL', title: '数据访问违例（MPU 拒绝访问）', step: '检查 MPU 区域配置与该地址的读写权限' },
  { bit: 3, code: 'MMFSR.MUNSTKERR', title: '异常返回时出栈失败', step: '检查被打断时的栈指针是否已被越界写坏' },
  { bit: 4, code: 'MMFSR.MSTKERR', title: '异常入栈失败', step: '检查主栈是否太小或已被栈溢出破坏' },
  { bit: 7, code: 'MMFSR.MMARVALID', title: 'MMFAR 里的地址有效', step: '用 MMFAR 定位被拒绝访问的具体地址' },
  { bit: 8, code: 'BFSR.IBUSERR', title: '取指总线错误', step: '确认向量表与代码区地址是否正确，Flash 是否被擦除' },
  { bit: 9, code: 'BFSR.PRECISERR', title: '精确总线错误（可定位到具体指令）', step: '看 PC/LR 指向的那条指令访问了哪个非法地址（常见是空指针或野指针）' },
  { bit: 10, code: 'BFSR.IMPRECISERR', title: '不精确总线错误（写缓冲延迟报错）', step: '打开写缓冲或加内存屏障后再复现，才能定位到具体写操作' },
  { bit: 11, code: 'BFSR.UNSTKERR', title: '异常返回出栈总线错误', step: '检查栈指针与栈上保存的返回地址' },
  { bit: 12, code: 'BFSR.STKERR', title: '异常入栈总线错误', step: '检查栈是否越界、链接脚本里 RAM 区间是否被外设占用' },
  { bit: 15, code: 'BFSR.BFARVALID', title: 'BFAR 里的地址有效', step: '用 BFAR 定位触发总线错误的外设或内存地址' },
  { bit: 16, code: 'UFSR.UNDEFINSTR', title: '执行了未定义指令', step: 'PC 是否跑飞；确认编译目标架构与芯片一致（Cortex-M3 不支持 FPU 指令）' },
  { bit: 17, code: 'UFSR.INVSTATE', title: '进入非 Thumb 状态（INVSTATE）', step: '函数指针低位没置 1 或跳转地址被算错，检查函数指针类型与强制转换' },
  { bit: 18, code: 'UFSR.INVPC', title: '异常返回地址非法（INVPC）', step: '检查 EXC_RETURN 与栈内容，常见于中断里调用返回后栈被破坏' },
  { bit: 19, code: 'UFSR.NOCP', title: '访问了未启用的协处理器（NOCP）', step: 'M3 无 FPU；若代码里有 float 运算，确认编译选项没有生成硬件浮点指令' },
  { bit: 24, code: 'UFSR.UNALIGNED', title: '非对齐访问（UNALIGNED）', step: '检查对结构体指针或 uint32_t* 的强制转换与偏移' },
  { bit: 25, code: 'UFSR.DIVBYZERO', title: '除零（DIVBYZERO）', step: '在除法前保护分母，尤其是编码器速度为 0 时算 PID 的场景' },
];

const HFSR_FLAGS: Array<{ bit: number; code: string; title: string; step: string }> = [
  { bit: 1, code: 'HFSR.VECTTBL', title: '取向量表时总线错误', step: '检查 VTOR 与向量表地址、链接脚本起始地址' },
  { bit: 30, code: 'HFSR.FORCED', title: '由可配置异常升级为 HardFault', step: '打开对应的可配置异常（如 UsageFault/BusFault）使能位，才能看到真实原因' },
  { bit: 31, code: 'HFSR.DEBUGEVT', title: '调试事件导致的 HardFault', step: '检查断点/观察点配置，或调试器是否在异常处理中强行暂停' },
];

const EXCEPTIONS: Record<number, string> = {
  1: 'Reset',
  2: 'NMI',
  3: 'HardFault',
  4: 'MemManage',
  5: 'BusFault',
  6: 'UsageFault',
  11: 'SVCall',
  12: 'DebugMonitor',
  14: 'PendSV',
  15: 'SysTick',
};

export function parseRegisterValue(value: string | number | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  const parsed = trimmed.startsWith('0x') ? Number.parseInt(trimmed.slice(2), 16) : Number.parseInt(trimmed, 16);
  return Number.isFinite(parsed) ? parsed : null;
}

export function describeException(exceptionNumber: number): string {
  if (exceptionNumber === 0) return '线程模式（不在异常处理中）';
  if (EXCEPTIONS[exceptionNumber]) return `${EXCEPTIONS[exceptionNumber]}（异常号 ${exceptionNumber}）`;
  if (exceptionNumber >= 16) return `外部中断 IRQ${exceptionNumber - 16}（异常号 ${exceptionNumber}）`;
  return `异常号 ${exceptionNumber}`;
}

/** EXC_RETURN 说明被打断时用的是主栈还是进程栈。 */
export function describeStack(lr: number | null): { text: string; evidence: string } | null {
  if (lr === null) return null;
  // JS 位运算按 int32 计算，这里统一转回无符号再比较
  if (((lr & 0xffffff00) >>> 0) !== 0xffffff00) return null;
  if (lr === 0xfffffffd) return { text: '线程模式使用进程栈 PSP', evidence: 'EXC_RETURN=0xFFFFFFFD（PSP，非浮点）' };
  if (lr === 0xffffffe9) return { text: '线程模式使用进程栈 PSP（浮点扩展帧）', evidence: 'EXC_RETURN=0xFFFFFFE9（PSP，浮点）' };
  if (lr === 0xfffffff1) return { text: '线程模式使用主栈 MSP', evidence: 'EXC_RETURN=0xFFFFFFF1（MSP）' };
  if (lr === 0xffffffe1) return { text: '异常处理中使用主栈 MSP', evidence: 'EXC_RETURN=0xFFFFFFE1（MSP，嵌套异常）' };
  if (lr === 0xffffffed) return { text: '线程模式回到进程栈 PSP（无浮点）', evidence: `EXC_RETURN=0x${lr.toString(16).toUpperCase()}` };
  return { text: 'EXC_RETURN 处于异常返回编码', evidence: `EXC_RETURN=0x${lr.toString(16).toUpperCase()}` };
}

/**
 * 解读一次暂停现场。寄存器缺项时只会少给结论，不会编造。
 * 返回的 severity 与文本可直接作为诊断卡片渲染。
 */
export function analyzeFault(registers: RegisterMap): FaultReport {
  const normalized: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(registers)) normalized[key.toLowerCase()] = parseRegisterValue(value);

  const pc = normalized.pc ?? null;
  const lr = normalized.lr ?? null;
  const sp = normalized.sp ?? normalized.msp ?? null;
  const xpsr = normalized.xpsr ?? null;
  const cfsr = normalized.cfsr ?? null;
  const hfsr = normalized.hfsr ?? null;
  const mmfar = normalized.mmfar ?? null;
  const bfar = normalized.bfar ?? null;

  const ipsr = xpsr === null ? 0 : xpsr & 0x1ff;
  const evidence: string[] = [];
  const flags: string[] = [];
  const nextSteps: string[] = [];

  if (pc !== null) evidence.push(`PC = 0x${pc.toString(16).toUpperCase().padStart(8, '0')}${describeAddress(pc) ? `（${describeAddress(pc)}）` : ''}`);
  if (lr !== null) evidence.push(`LR = 0x${lr.toString(16).toUpperCase().padStart(8, '0')}`);
  if (sp !== null) evidence.push(`SP = 0x${sp.toString(16).toUpperCase().padStart(8, '0')}`);
  if (xpsr !== null) evidence.push(`xPSR = 0x${xpsr.toString(16).toUpperCase().padStart(8, '0')} · ${describeException(ipsr)}`);
  const stack = describeStack(lr);
  if (stack) evidence.push(stack.evidence);

  for (const flag of [...CFSR_FLAGS, ...HFSR_FLAGS]) {
    const register = flag.code.startsWith('HFSR') ? hfsr : cfsr;
    if (register === null || !Number.isInteger(register)) continue;
    if ((register & (1 << flag.bit)) === 0) continue;
    flags.push(flag.code);
    evidence.push(`${flag.code}：${flag.title}`);
    nextSteps.push(flag.step);
    if ((flag.code.endsWith('MMARVALID') || flag.code.endsWith('BFARVALID'))) {
      const address = flag.code.startsWith('MM') ? mmfar : bfar;
      if (address !== null) evidence.push(`${flag.code.startsWith('MM') ? 'MMFAR' : 'BFAR'} = 0x${address.toString(16).toUpperCase().padStart(8, '0')}`);
    }
  }

  if (xpsr !== null && (xpsr & 0x01000000) === 0) {
    flags.push('xPSR.T=0');
    evidence.push('xPSR.T = 0：CPU 不处于 Thumb 状态');
    nextSteps.push('检查是否有函数指针/跳转地址把最低位写成了 0，Cortex-M 只支持 Thumb 指令');
  }

  const inHandler = ipsr !== 0;
  if (flags.length === 0) {
    return {
      stopped: true,
      exception: describeException(ipsr),
      severity: 'info',
      title: inHandler ? `暂停在异常处理中：${describeException(ipsr)}` : '暂停线程模式，没有故障标志',
      summary: 'CFSR / HFSR 均为 0，说明这次暂停不是由硬件故障触发的；如果是调试器主动暂停，寄存器现场可以直接用于比对。',
      evidence,
      nextSteps: ['如果要找偶发卡死，先让固件正常运行，再在怀疑的位置下断点或打开故障寄存器快照'],
      flags,
    };
  }

  const forced = hfsr !== null && (hfsr & (1 << 30)) !== 0;
  const critical = ipsr === 3 || cfsr !== null || forced;
  const title = ipsr === 3 ? 'HardFault：CPU 已停在故障处理里' : `故障标志已置位（${flags.slice(0, 2).join(' / ')}）`;
  const summary = [
    cfsr !== null ? `CFSR=0x${cfsr.toString(16).toUpperCase().padStart(8, '0')}` : '',
    hfsr !== null ? `HFSR=0x${hfsr.toString(16).toUpperCase().padStart(8, '0')}` : '',
    forced ? '硬件把可配置异常升级成了 HardFault，真实原因多半在下面的 CFSR 位里' : '',
  ].filter(Boolean).join('；') || '寄存器现场显示存在故障标志';

  if (nextSteps.length === 0) nextSteps.push('在 HardFault_Handler 里加断点，抓取当时的栈内容与 CFSR 快照');
  nextSteps.push('把 PC/LR 与反汇编对照，确认是固件自身跳飞还是外设/供电异常导致访问出错');

  return {
    stopped: true,
    exception: describeException(ipsr),
    severity: critical ? 'critical' : 'warning',
    title,
    summary,
    evidence,
    nextSteps,
    flags,
  };
}

function describeAddress(address: number): string | null {
  if (address === 0xfffffffd || address === 0xffffffed) return 'EXC_RETURN';
  if (address >= 0x08000000 && address < 0x09000000) return '主 Flash 区';
  if (address >= 0x20000000 && address < 0x20100000) return 'SRAM 区';
  if (address >= 0x40000000 && address < 0x60000000) return '外设寄存器区';
  if (address >= 0xe0000000 && address < 0xe00ff000) return '内核私有外设（NVIC/SCB）';
  if (address < 0x00010000) return '低地址，疑似野指针或未初始化跳转';
  return null;
}
