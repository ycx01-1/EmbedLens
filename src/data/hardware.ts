import type { ParameterDefinition, Scenario, ScopeChannel } from '../types/telemetry';

export interface HardwareModule {
  id: string;
  name: string;
  model: string;
  kind: 'controller' | 'sensor' | 'driver' | 'communication' | 'power' | 'actuator';
  description: string;
  metrics: Array<{ label: string; signal: string; unit: string; precision?: number }>;
}

export interface PinDefinition {
  id: string;
  moduleId: string;
  function: string;
  expectedMode: string;
  net: string;
  /** 该引脚对应的遥测信号，用于按装配预期检查信号是否上报 */
  signal?: string;
}

export const HARDWARE_MODULES: HardwareModule[] = [
  {
    id: 'mcu',
    name: '主控板',
    model: 'STM32F103C8T6 · Blue Pill',
    kind: 'controller',
    description: '72 MHz Cortex-M3，运行循迹控制与遥测协议。',
    metrics: [
      { label: '核心温度', signal: 'mcu.temperature', unit: '°C', precision: 1 },
      { label: '控制周期', signal: 'mcu.loopTime', unit: 'µs', precision: 0 },
    ],
  },
  {
    id: 'ir-array',
    name: '循迹传感器',
    model: '5 路 TCRT5000 · ADC',
    kind: 'sensor',
    description: '五路反射式红外采样，IR3 位于阵列中央。',
    metrics: [
      { label: '线路偏差', signal: 'line.error', unit: '', precision: 3 },
      { label: '中央采样', signal: 'sensor.ir3', unit: '', precision: 0 },
    ],
  },
  {
    id: 'motor-driver',
    name: '电机驱动',
    model: 'TB6612FNG · 双 H 桥',
    kind: 'driver',
    description: '双路 PWM 输出，独立于逻辑电源供电。',
    metrics: [
      { label: '左侧 PWM', signal: 'motor.leftPwm', unit: '%', precision: 0 },
      { label: '右侧 PWM', signal: 'motor.rightPwm', unit: '%', precision: 0 },
    ],
  },
  {
    id: 'motor-left',
    name: '左电机',
    model: 'GA25-370 · 编码器',
    kind: 'actuator',
    description: '带测速编码器的直流减速电机。',
    metrics: [{ label: '实际转速', signal: 'motor.leftSpeed', unit: 'm/s', precision: 3 }],
  },
  {
    id: 'motor-right',
    name: '右电机',
    model: 'GA25-370 · 编码器',
    kind: 'actuator',
    description: '带测速编码器的直流减速电机。',
    metrics: [{ label: '实际转速', signal: 'motor.rightSpeed', unit: 'm/s', precision: 3 }],
  },
  {
    id: 'wireless',
    name: '无线链路',
    model: 'BLE / UART · 115200 baud',
    kind: 'communication',
    description: '运动时透传遥测帧并接收受限参数命令。',
    metrics: [
      { label: '信号强度', signal: 'link.rssi', unit: 'dBm', precision: 0 },
      { label: '往返延迟', signal: 'link.latency', unit: 'ms', precision: 0 },
    ],
  },
  {
    id: 'power',
    name: '动力电池',
    model: '3S Li-ion · 11.1 V',
    kind: 'power',
    description: '电池电压经分压采样，低压阈值可配置。',
    metrics: [{ label: '母线电压', signal: 'power.voltage', unit: 'V', precision: 2 }],
  },
];

export const PIN_DEFINITIONS: PinDefinition[] = [
  { id: 'PA0', moduleId: 'ir-array', function: 'IR1 模拟输入', expectedMode: 'ADC1_IN0', net: 'NET_IR_1', signal: 'sensor.ir1' },
  { id: 'PA1', moduleId: 'ir-array', function: 'IR2 模拟输入', expectedMode: 'ADC1_IN1', net: 'NET_IR_2', signal: 'sensor.ir2' },
  { id: 'PA2', moduleId: 'ir-array', function: 'IR3 模拟输入', expectedMode: 'ADC1_IN2', net: 'NET_IR_3', signal: 'sensor.ir3' },
  { id: 'PA3', moduleId: 'ir-array', function: 'IR4 模拟输入', expectedMode: 'ADC1_IN3', net: 'NET_IR_4', signal: 'sensor.ir4' },
  { id: 'PA4', moduleId: 'ir-array', function: 'IR5 模拟输入', expectedMode: 'ADC1_IN4', net: 'NET_IR_5', signal: 'sensor.ir5' },
  { id: 'PA8', moduleId: 'motor-driver', function: '左电机 PWM', expectedMode: 'TIM1_CH1', net: 'NET_PWM_L', signal: 'motor.leftPwm' },
  { id: 'PA9', moduleId: 'wireless', function: '无线模块 TX', expectedMode: 'USART1_TX', net: 'NET_BT_RX' },
  { id: 'PA10', moduleId: 'wireless', function: '无线模块 RX', expectedMode: 'USART1_RX', net: 'NET_BT_TX', signal: 'link.rssi' },
  { id: 'PA11', moduleId: 'motor-driver', function: '右电机 PWM', expectedMode: 'TIM1_CH4', net: 'NET_PWM_R', signal: 'motor.rightPwm' },
  { id: 'PB6', moduleId: 'motor-left', function: '左编码器 A', expectedMode: 'TIM4_CH1', net: 'NET_ENC_LA', signal: 'motor.leftSpeed' },
  { id: 'PB7', moduleId: 'motor-left', function: '左编码器 B', expectedMode: 'TIM4_CH2', net: 'NET_ENC_LB' },
  { id: 'PB8', moduleId: 'motor-right', function: '右编码器 A', expectedMode: 'TIM4_CH3', net: 'NET_ENC_RA', signal: 'motor.rightSpeed' },
  { id: 'PB0', moduleId: 'power', function: '电池分压采样', expectedMode: 'ADC1_IN8', net: 'NET_VBAT_SENSE', signal: 'power.voltage' },
];

export const PARAMETER_DEFINITIONS: ParameterDefinition[] = [
  { key: 'kp', label: '比例增益 Kp', min: 0, max: 5, step: 0.05, unit: '', description: '响应当前线路偏差；过大容易左右振荡。' },
  { key: 'ki', label: '积分增益 Ki', min: 0, max: 2, step: 0.01, unit: '', description: '消除持续偏差；建议从小值开始，避免积分累积。' },
  { key: 'kd', label: '微分增益 Kd', min: 0, max: 2, step: 0.01, unit: '', description: '抑制快速转向；过大会放大传感器噪声。' },
  { key: 'targetSpeed', label: '目标速度', min: 0.1, max: 1.2, step: 0.05, unit: 'm/s', description: '首版软件限幅为 1.2 m/s，实机下发仍需设备二次校验。' },
];

export const DEFAULT_PARAMETERS = { kp: 1.8, ki: 0.08, kd: 0.32, targetSpeed: 0.65 };

export const SCOPE_CHANNELS: ScopeChannel[] = [
  { key: 'line.error', label: '线路偏差', unit: '', color: '#65d6c2', precision: 3 },
  { key: 'motor.leftSpeed', label: '左轮速度', unit: 'm/s', color: '#75a7e8', precision: 3 },
  { key: 'motor.rightSpeed', label: '右轮速度', unit: 'm/s', color: '#e5b86b', precision: 3 },
  { key: 'motor.leftPwm', label: '左侧 PWM', unit: '%', color: '#d88b7e', precision: 1 },
  { key: 'power.voltage', label: '电池电压', unit: 'V', color: '#a6c878', precision: 2 },
  { key: 'mcu.temperature', label: '核心温度', unit: '°C', color: '#c69bd7', precision: 1 },
];

export const SCENARIOS: Array<{ id: Scenario; label: string; description: string }> = [
  { id: 'normal', label: '正常运行', description: '五路传感器与双电机工作正常' },
  { id: 'ir-disconnected', label: 'IR3 采样无效', description: '模拟中央红外通道断连或传感器失效' },
  { id: 'ir-railed', label: '红外全部饱和', description: '五路红外读数同时压到 0，模拟传感器供电或地断开' },
  { id: 'motor-stalled', label: '左电机堵转', description: '保持 PWM 输出，但左轮速度接近零' },
  { id: 'encoder-reversed', label: '右轮编码器接反', description: '右轮正转但速度反馈为负，模拟编码器 A/B 相接反' },
  { id: 'low-battery', label: '电池低压', description: '母线电压缓慢下降并触发阈值诊断' },
  { id: 'pin-mismatch', label: 'PA1 配置冲突', description: '预期 ADC 输入被配置为推挽输出' },
  { id: 'packet-loss', label: '无线丢包', description: '随机丢弃遥测帧并增加链路延迟' },
];

export const MODULE_BY_ID = new Map(HARDWARE_MODULES.map((module) => [module.id, module]));
export const PIN_BY_ID = new Map(PIN_DEFINITIONS.map((pin) => [pin.id, pin]));
