/**
 * 常见硬件模型库：以毫米为单位的真实尺寸、排针位置与安装孔。
 * 尺寸来源分三档：datasheet（厂商图纸）、typical（常见成品模块实测均值）、measured（用户卡尺实测）。
 * 装配校验与三维模型都直接读取本文件，避免“模型一套数据、校验另一套数据”。
 */

export type PackCategory = 'controller' | 'driver' | 'sensor' | 'communication' | 'power' | 'actuator' | 'chassis';
export type DimensionSource = 'datasheet' | 'typical' | 'measured';
export type PinSide = 'left' | 'right' | 'front' | 'back' | 'top';

export interface PackSize {
  /** 板宽（x 方向，mm） */
  width: number;
  /** 板深（z 方向，mm） */
  depth: number;
  /** 高度，含排针（y 方向，mm） */
  height: number;
}

export interface PackPin {
  id: string;
  role: string;
  side: PinSide;
  /** 沿该边的中心偏移（mm），left/right 沿 z，front/back/top 沿 x */
  offset: number;
  /** 排针间距（mm），非排针引脚为 0 */
  pitch: number;
  /** 是否为模拟输入引脚 */
  analog?: boolean;
}

export interface BoardPack {
  id: string;
  name: string;
  model: string;
  category: PackCategory;
  /** 与 src/data/hardware.ts 中的模块 id 对应；纯库内模型可为空 */
  moduleId?: string;
  size: PackSize;
  dimensionSource: DimensionSource;
  /** 逻辑电平（V） */
  logicVoltage: number;
  /** 数字输入可承受的最高电压（V） */
  digitalInputMax: number;
  /** 模拟输入可承受的最高电压（V） */
  analogInputMax: number;
  /** 供电范围（V），无独立供电需求时为空 */
  supply?: { min: number; nominal: number; max: number };
  /** 该电机/舵机所带轮子的板卡 id；有值时三维场景会按它生成轮子 */
  wheelPackId?: string;
  pins: PackPin[];
  mountingHoles: Array<{ x: number; z: number; diameter: number }>;
  notes: string[];
}

export interface Placement {
  packId: string;
  /** 相对底板中心的 mm 坐标，x 向右，z 向前 */
  x: number;
  z: number;
  rotation?: 0 | 90 | 180 | 270;
  layer?: 'top' | 'bottom';
  /** 电机、车轮等本来就伸出底板的部件置为 true */
  allowOffPlate?: boolean;
  /** 覆盖默认模块 id，例如两个电机分别对应 motor-left / motor-right */
  moduleId?: string;
  /** 覆盖该位置使用的轮子板卡 id（同一台电机换不同轮径/麦轮时使用） */
  wheelPackId?: string;
  /** 叠层位置：0 为贴底板，1 为放在第一层支架上（云台、二层板）；不同层的部件不判定重叠 */
  stackLevel?: number;
  label?: string;
}

export type ConnectionKind = 'analog' | 'digital' | 'pwm' | 'uart' | 'power' | 'ground';

export interface AssemblyConnection {
  id: string;
  net: string;
  kind: ConnectionKind;
  from: { packId: string; pin: string };
  to: { packId: string; pin: string };
  signal?: string;
  color: string;
  note?: string;
  /** 该接线要求主控引脚所处的模式；固件上报不一致即为配置冲突 */
  mode?: string;
  /** 这条线实际电压（V）；默认取供电端标称值，降压模块输出等需要显式填写 */
  voltage?: number;
  /** 线上串了分压/电平转换时的衰减系数（0–1）；缺省 1 表示直连 */
  attenuation?: number;
}

export interface AssemblyPreset {
  id: string;
  name: string;
  description: string;
  plate: { packId: string; width: number; depth: number; thickness: number };
  placements: Placement[];
  connections: AssemblyConnection[];
  notes: string[];
}

function headerPins(entries: Array<[string, string]>, side: 'left' | 'right', pitch = 2.54): PackPin[] {
  const span = (entries.length - 1) * pitch;
  return entries.map(([id, role], index) => ({
    id,
    role,
    side,
    offset: index * pitch - span / 2,
    pitch,
    analog: role.includes('ADC'),
  }));
}

function edgePins(entries: Array<[string, string]>, side: PinSide, pitch = 2.54, analog = false): PackPin[] {
  const span = (entries.length - 1) * pitch;
  return entries.map(([id, role], index) => ({
    id,
    role,
    side,
    offset: index * pitch - span / 2,
    pitch,
    analog: analog || role.includes('ADC'),
  }));
}

const BLUEPILL_RIGHT: Array<[string, string]> = [
  ['VB', '电池供电'],
  ['PC13', '板载 LED'],
  ['PC14', '低速晶振'],
  ['PC15', '低速晶振'],
  ['PA0', 'ADC1_IN0 / TIM2_CH1'],
  ['PA1', 'ADC1_IN1 / TIM2_CH2'],
  ['PA2', 'ADC1_IN2 / USART2_TX'],
  ['PA3', 'ADC1_IN3 / USART2_RX'],
  ['PA4', 'ADC1_IN4 / SPI1_NSS'],
  ['PA5', 'ADC1_IN5 / SPI1_SCK'],
  ['PA6', 'ADC1_IN6 / TIM3_CH1'],
  ['PA7', 'ADC1_IN7 / TIM3_CH2'],
  ['PB0', 'ADC1_IN8 / TIM3_CH3'],
  ['PB1', 'ADC1_IN9 / TIM3_CH4'],
  ['PB10', 'I2C2_SCL / USART3_TX'],
  ['PB11', 'I2C2_SDA / USART3_RX'],
  ['R', '复位'],
  ['3V3', '逻辑电源'],
  ['G', '地'],
  ['5V', '5V 输入（板载稳压）'],
];

const BLUEPILL_LEFT: Array<[string, string]> = [
  ['3V3', '逻辑电源'],
  ['G', '地'],
  ['5V', '5V 输入（板载稳压）'],
  ['PB9', 'I2C1_SDA'],
  ['PB8', 'I2C1_SCL'],
  ['PB7', 'TIM4_CH2 / I2C1_SDA'],
  ['PB6', 'TIM4_CH1 / I2C1_SCL'],
  ['PB5', 'SPI1_MOSI'],
  ['PB4', 'SPI1_MISO'],
  ['PB3', 'SPI1_SCK'],
  ['PA15', 'TIM2_CH1 / JTDI'],
  ['PA12', 'USB D+ / TIM1_CH2'],
  ['PA11', 'USB D- / TIM1_CH4'],
  ['PA10', 'USART1_RX'],
  ['PA9', 'USART1_TX'],
  ['PA8', 'TIM1_CH1'],
  ['PB15', 'SPI2_MOSI'],
  ['PB14', 'SPI2_MISO'],
  ['PB13', 'SPI2_SCK'],
  ['PB12', 'SPI2_NSS'],
];

const ESP32_LEFT: Array<[string, string]> = [
  ['EN', '使能'],
  ['36', 'GPIO36 / ADC1_CH0（仅输入）'],
  ['39', 'GPIO39 / ADC1_CH3（仅输入）'],
  ['34', 'GPIO34 / ADC1_CH6（仅输入）'],
  ['35', 'GPIO35 / ADC1_CH7（仅输入）'],
  ['32', 'GPIO32 / ADC1_CH4'],
  ['33', 'GPIO33 / ADC1_CH5'],
  ['25', 'GPIO25 / DAC1'],
  ['26', 'GPIO26 / DAC2'],
  ['27', 'GPIO27'],
  ['14', 'GPIO14 / HSPI_SCK'],
  ['12', 'GPIO12 / HSPI_MISO'],
  ['13', 'GPIO13 / HSPI_MOSI'],
  ['GND', '地'],
  ['VIN', '5V 输入'],
];

const ESP32_RIGHT: Array<[string, string]> = [
  ['23', 'GPIO23 / VSPI_MOSI'],
  ['22', 'GPIO22 / I2C_SCL'],
  ['TX0', 'GPIO1 / UART0_TX'],
  ['RX0', 'GPIO3 / UART0_RX'],
  ['21', 'GPIO21 / I2C_SDA'],
  ['GND', '地'],
  ['19', 'GPIO19 / VSPI_MISO'],
  ['18', 'GPIO18 / VSPI_SCK'],
  ['5', 'GPIO5'],
  ['17', 'GPIO17 / UART2_TX'],
  ['16', 'GPIO16 / UART2_RX'],
  ['4', 'GPIO4'],
  ['2', 'GPIO2 / 板载 LED'],
  ['15', 'GPIO15'],
  ['GND', '地'],
];

export const BOARD_PACKS: BoardPack[] = [
  {
    id: 'chassis-2wd',
    name: '二驱底板',
    model: '亚克力双层底盘 · 120 × 160 mm',
    category: 'chassis',
    size: { width: 120, depth: 160, height: 3 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    pins: [],
    mountingHoles: [
      { x: -48, z: -68, diameter: 3.2 },
      { x: 48, z: -68, diameter: 3.2 },
      { x: -48, z: 68, diameter: 3.2 },
      { x: 48, z: 68, diameter: 3.2 },
      { x: -48, z: 0, diameter: 3.2 },
      { x: 48, z: 0, diameter: 3.2 },
    ],
    notes: ['常见 2WD 亚克力底盘，孔位按 M3 尼龙柱布置。', '不同批次孔距可能相差 1–2 mm，建议卡尺复核后改为 measured。'],
  },
  {
    id: 'wheel-65',
    name: '橡胶轮',
    model: '65 mm 轮 · 26 mm 宽',
    category: 'actuator',
    size: { width: 65, depth: 65, height: 26 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    pins: [],
    mountingHoles: [],
    notes: ['轮径直接决定测速换算：周长 = π × 65 mm ≈ 204 mm。'],
  },
  {
    id: 'wheel-mecanum-60',
    name: '麦轮',
    model: '60 mm 麦轮 · 45° 辊子',
    category: 'actuator',
    size: { width: 60, depth: 60, height: 26 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    pins: [],
    mountingHoles: [],
    notes: [
      '四个麦轮才能平移；同车左右轮的辊子方向必须镜像，装反会斜着跑。',
      '需要四路独立通道（两块 TB6612 或四路驱动），两路并联只能前进后退与原地转。',
    ],
  },
  {
    id: 'chassis-4wd-tt',
    name: '四驱底板',
    model: 'TT 电机四驱底盘 · 190 × 130 mm',
    category: 'chassis',
    size: { width: 190, depth: 130, height: 3 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    pins: [],
    mountingHoles: [
      { x: -70, z: -45, diameter: 3.2 },
      { x: 70, z: -45, diameter: 3.2 },
      { x: -70, z: 45, diameter: 3.2 },
      { x: 70, z: 45, diameter: 3.2 },
      { x: -70, z: 0, diameter: 3.2 },
      { x: 70, z: 0, diameter: 3.2 },
    ],
    notes: ['常见 TT 电机四驱套件底板，四角各有电机固定位；不同套件长宽可能相差 5 mm，建议卡尺复核后改为 measured。'],
  },
  {
    id: 'motor-tt',
    name: 'TT 减速电机',
    model: 'TT 电机 · 1:48 双轴 · 3–6 V',
    category: 'actuator',
    size: { width: 70, depth: 22, height: 18 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    supply: { min: 3, nominal: 6, max: 7.5 },
    wheelPackId: 'wheel-65',
    pins: [],
    mountingHoles: [],
    notes: [
      '只有两根电机线，直接接到驱动输出端；接线表只记录主控到驱动的信号线，不把电机线算作网络。',
      '空载约 200 mA，堵转可达 1.5 A；四驱并联时单路电流容易超过 TB6612 的 1.2 A，建议加限流或换 MOS 驱动。',
      '无编码器，测速只能靠软件估算或外加码盘。',
    ],
  },
  {
    id: 'motor-ga25',
    name: '减速电机',
    model: 'GA25-370 · 编码器 · 12 V',
    category: 'actuator',
    moduleId: 'motor-left',
    size: { width: 25, depth: 64, height: 25 },
    dimensionSource: 'typical',
    logicVoltage: 5,
    digitalInputMax: 5,
    analogInputMax: 5,
    supply: { min: 6, nominal: 12, max: 15 },
    wheelPackId: 'wheel-65',
    pins: edgePins(
      [
        ['M+', '电机正极'],
        ['M-', '电机负极'],
        ['VCC', '编码器电源'],
        ['GND', '编码器地'],
        ['A', '编码器 A 相'],
        ['B', '编码器 B 相'],
      ],
      'top',
      2.54,
    ),
    mountingHoles: [],
    notes: ['编码器需 5 V 供电，AB 相为开漏输出；接入 3.3 V 主控时按数字输入处理。', '同系列存在 6 V / 12 V 两种绕组，装车前务必确认铭牌。'],
  },
  {
    id: 'bluepill',
    name: 'STM32 主控',
    model: 'STM32F103C8T6 · Blue Pill',
    category: 'controller',
    moduleId: 'mcu',
    size: { width: 22.5, depth: 53, height: 10.5 },
    dimensionSource: 'datasheet',
    logicVoltage: 3.3,
    digitalInputMax: 5,
    analogInputMax: 3.3,
    supply: { min: 3.6, nominal: 5, max: 5.5 },
    pins: [...headerPins(BLUEPILL_RIGHT, 'right'), ...headerPins(BLUEPILL_LEFT, 'left')],
    mountingHoles: [],
    notes: [
      'PCB 53 × 22.5 mm，板厚 1.6 mm，插针后总高约 10.5 mm。',
      '没有安装孔，通常用双面胶或尼龙柱夹持固定。',
      'PA0–PA7、PB0–PB1 为 ADC 输入，非 5 V 耐受；串口等数字脚多数可耐 5 V。',
    ],
  },
  {
    id: 'esp32-devkit',
    name: 'ESP32 主控',
    model: 'ESP32-WROOM-32 DevKit V1 · 30 Pin',
    category: 'controller',
    moduleId: 'mcu',
    size: { width: 28, depth: 54, height: 12 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 3.6,
    analogInputMax: 3.3,
    supply: { min: 4.5, nominal: 5, max: 5.5 },
    pins: [...headerPins(ESP32_RIGHT, 'right'), ...headerPins(ESP32_LEFT, 'left')],
    mountingHoles: [],
    notes: [
      'ADC1（GPIO32–39）可与 Wi-Fi 同时使用；ADC2 在 Wi-Fi 工作时不可用。',
      'GPIO34–39 只能输入，不能输出 PWM。',
      '所有 IO 不耐 5 V，5 V 传感器必须分压或电平转换。',
    ],
  },
  {
    id: 'nucleo-f103rb',
    name: 'STM32 官方板',
    model: 'NUCLEO-F103RB · 75 × 70 mm',
    category: 'controller',
    moduleId: 'mcu',
    size: { width: 75, depth: 70, height: 15 },
    dimensionSource: 'datasheet',
    logicVoltage: 3.3,
    digitalInputMax: 5,
    analogInputMax: 3.3,
    supply: { min: 4.75, nominal: 5, max: 5.25 },
    pins: [],
    mountingHoles: [
      { x: -27.94, z: -22.86, diameter: 3.2 },
      { x: 27.94, z: -22.86, diameter: 3.2 },
      { x: -27.94, z: 22.86, diameter: 3.2 },
      { x: 27.94, z: 22.86, diameter: 3.2 },
    ],
    notes: ['板载 ST-Link，可直接用 SWD 读取寄存器与变量。', 'Arduino 排针与 ST Morpho 双排针，接线前先确认丝印。'],
  },
  {
    id: 'tb6612',
    name: '双路电机驱动',
    model: 'TB6612FNG · 1.2 A 连续',
    category: 'driver',
    moduleId: 'motor-driver',
    size: { width: 26, depth: 18, height: 5 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 5,
    analogInputMax: 5,
    supply: { min: 2.5, nominal: 12, max: 13.5 },
    pins: [
      ...edgePins(
        [
          ['VM', '电机电源'],
          ['VCC', '逻辑电源'],
          ['GND', '地'],
          ['AO1', '左电机 +'],
          ['AO2', '左电机 -'],
          ['BO1', '右电机 +'],
          ['BO2', '右电机 -'],
        ],
        'front',
      ),
      ...edgePins(
        [
          ['PWMA', '左路 PWM'],
          ['AIN1', '左路方向 1'],
          ['AIN2', '左路方向 2'],
          ['PWMB', '右路 PWM'],
          ['BIN1', '右路方向 1'],
          ['BIN2', '右路方向 2'],
          ['STBY', '待机（高电平使能）'],
        ],
        'back',
      ),
    ],
    mountingHoles: [
      { x: -9, z: 6, diameter: 2 },
      { x: 9, z: 6, diameter: 2 },
      { x: -9, z: -6, diameter: 2 },
      { x: 9, z: -6, diameter: 2 },
    ],
    notes: ['VM 最高 13.5 V，3S 满电 12.6 V 已接近上限，勿再叠加。', 'STBY 悬空会停机，必须接逻辑高电平。'],
  },
  {
    id: 'l298n',
    name: '双路电机驱动',
    model: 'L298N 模块 · 43 × 43 mm',
    category: 'driver',
    moduleId: 'motor-driver',
    size: { width: 43, depth: 43, height: 27 },
    dimensionSource: 'typical',
    logicVoltage: 5,
    digitalInputMax: 5,
    analogInputMax: 5,
    supply: { min: 5, nominal: 12, max: 35 },
    pins: edgePins(
      [
        ['ENA', '左路使能'],
        ['IN1', '左路方向 1'],
        ['IN2', '左路方向 2'],
        ['IN3', '右路方向 1'],
        ['IN4', '右路方向 2'],
        ['ENB', '右路使能'],
      ],
      'front',
    ),
    mountingHoles: [],
    notes: ['压降约 2 V，低占空比时电机几乎不转。', '逻辑 5 V 输入接 3.3 V 主控一般可用，但请确认高电平阈值。'],
  },
  {
    id: 'ir5-tcrt5000',
    name: '循迹传感器',
    model: '5 路 TCRT5000 · 68 × 22 mm',
    category: 'sensor',
    moduleId: 'ir-array',
    size: { width: 68, depth: 22, height: 10 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 3.3,
    analogInputMax: 3.3,
    supply: { min: 3.3, nominal: 3.3, max: 5 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['GND', '地'],
        ['OUT1', '第 1 路输出'],
        ['OUT2', '第 2 路输出'],
        ['OUT3', '第 3 路输出'],
        ['OUT4', '第 4 路输出'],
        ['OUT5', '第 5 路输出'],
      ],
      'back',
    ),
    mountingHoles: [],
    notes: ['输出为模拟量，输出摆幅跟随 VCC；用 5 V 供电会超过 STM32 ADC 的 3.3 V 上限。', '探头离地 8–15 mm 时灵敏度最佳。'],
  },
  {
    id: 'hc05',
    name: '蓝牙模块',
    model: 'HC-05 透传 · 27 × 13 mm',
    category: 'communication',
    moduleId: 'wireless',
    size: { width: 27, depth: 13, height: 4 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 3.3,
    analogInputMax: 3.3,
    supply: { min: 3.6, nominal: 5, max: 6 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['GND', '地'],
        ['TXD', '模块发送'],
        ['RXD', '模块接收'],
        ['EN', '进入 AT 模式'],
      ],
      'back',
    ),
    mountingHoles: [],
    notes: ['出厂 9600 bps，改 115200 需在 AT 模式设置。', '握手线必须交叉：主控 TX ↔ 模块 RXD。'],
  },
  {
    id: 'battery-3s',
    name: '动力电池',
    model: '3S 18650 电池盒 · 58 × 70 mm',
    category: 'power',
    moduleId: 'power',
    size: { width: 58, depth: 70, height: 21 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    supply: { min: 9, nominal: 11.1, max: 12.6 },
    pins: edgePins(
      [
        ['B+', '电池正极'],
        ['B-', '电池负极'],
        ['DIV', '分压采样'],
      ],
      'top',
    ),
    mountingHoles: [],
    notes: ['满电 12.6 V，欠压保护建议设在 9.6 V。', '分压比 1:11 时 12.6 V 对应 ADC 1.15 V，留足余量。'],
  },
  {
    id: 'buck-lm2596',
    name: '降压模块',
    model: 'LM2596 可调降压 · 43 × 21 mm',
    category: 'power',
    size: { width: 43, depth: 21, height: 14 },
    dimensionSource: 'typical',
    logicVoltage: 0,
    digitalInputMax: 0,
    analogInputMax: 0,
    supply: { min: 8, nominal: 12, max: 36 },
    pins: edgePins(
      [
        ['IN+', '输入正'],
        ['IN-', '输入负'],
        ['OUT+', '输出正'],
        ['OUT-', '输出负'],
      ],
      'front',
    ),
    mountingHoles: [],
    notes: ['出厂输出约 5 V，务必先用万用表确认再接入主控。', '降压后 5 V 电流建议不超过 2 A。'],
  },
  {
    id: 'mpu6050',
    name: '姿态传感器',
    model: 'GY-521 / MPU6050 · 21 × 16 mm',
    category: 'sensor',
    size: { width: 21, depth: 16, height: 3 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 3.3,
    analogInputMax: 3.3,
    supply: { min: 3.3, nominal: 3.3, max: 5 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['GND', '地'],
        ['SCL', 'I2C 时钟'],
        ['SDA', 'I2C 数据'],
        ['XDA', '辅助 I2C 数据'],
        ['XCL', '辅助 I2C 时钟'],
        ['INT', '中断'],
      ],
      'front',
    ),
    mountingHoles: [{ x: 0, z: 0, diameter: 3 }],
    notes: ['默认地址 0x68，AD0 拉高变为 0x69。', 'I2C 上拉电阻板载 4.7 kΩ。'],
  },
  {
    id: 'hc-sr04',
    name: '超声波测距',
    model: 'HC-SR04 · 45 × 20 mm',
    category: 'sensor',
    size: { width: 45, depth: 20, height: 15 },
    dimensionSource: 'typical',
    logicVoltage: 5,
    digitalInputMax: 5,
    analogInputMax: 5,
    supply: { min: 4.5, nominal: 5, max: 5.5 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['TRIG', '触发'],
        ['ECHO', '回响'],
        ['GND', '地'],
      ],
      'back',
    ),
    mountingHoles: [],
    notes: ['ECHO 输出 5 V，接 3.3 V 主控需要分压。', '最小盲区约 2 cm。'],
  },
  {
    id: 'oled-096',
    name: 'OLED 屏',
    model: '0.96" I2C SSD1306 · 27 × 27 mm',
    category: 'sensor',
    size: { width: 27, depth: 27, height: 4 },
    dimensionSource: 'typical',
    logicVoltage: 3.3,
    digitalInputMax: 3.3,
    analogInputMax: 3.3,
    supply: { min: 3.3, nominal: 3.3, max: 5 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['GND', '地'],
        ['SCL', 'I2C 时钟'],
        ['SDA', 'I2C 数据'],
      ],
      'back',
    ),
    mountingHoles: [
      { x: -11, z: -11, diameter: 2 },
      { x: 11, z: -11, diameter: 2 },
      { x: -11, z: 11, diameter: 2 },
      { x: 11, z: 11, diameter: 2 },
    ],
    notes: ['默认地址 0x3C。', '可视区约 21.7 × 11 mm。'],
  },
  {
    id: 'sg90',
    name: '舵机',
    model: 'SG90 · 22.8 × 12.2 mm',
    category: 'actuator',
    size: { width: 22.8, depth: 12.2, height: 22.5 },
    dimensionSource: 'datasheet',
    logicVoltage: 5,
    digitalInputMax: 5,
    analogInputMax: 5,
    supply: { min: 4.8, nominal: 5, max: 6 },
    pins: edgePins(
      [
        ['VCC', '电源'],
        ['GND', '地'],
        ['PWM', '信号'],
      ],
      'top',
    ),
    mountingHoles: [
      { x: -10, z: 0, diameter: 2 },
      { x: 10, z: 0, diameter: 2 },
    ],
    notes: ['堵转电流约 700 mA，不能直接由主控 3.3 V 稳压供电。', 'PWM 周期 20 ms，脉宽 0.5–2.5 ms。'],
  },
];

// 一块底板放两块 TB6612 时，接线要能分别指向 A/B 两块驱动，
// 因此派生一个独立板卡 id（同封装、同引脚），而不是让两块共用 'tb6612'。
const TB6612_BASE = BOARD_PACKS.find((pack) => pack.id === 'tb6612');
if (TB6612_BASE) {
  BOARD_PACKS.push({
    ...TB6612_BASE,
    id: 'tb6612-b',
    name: '双路电机驱动 B',
    model: 'TB6612FNG · 第二块驱动',
    notes: ['与第一块共用 VM 与地，STBY 也要拉高。', '用于四路独立驱动（麦轮平移、四轮独立闭环）。'],
  });
}

// 双轴云台有两台同型号舵机，接线要能分别指向方位/俯仰，所以同样派生一个 B 号板卡。
const SERVO_BASE = BOARD_PACKS.find((pack) => pack.id === 'sg90');
if (SERVO_BASE) {
  BOARD_PACKS.push({
    ...SERVO_BASE,
    id: 'sg90-b',
    name: '舵机 B',
    model: 'SG90 · 俯仰/第二轴',
    notes: ['与第一台共用 5 V 与地，但信号要独立一路 PWM。'],
  });
}

export const PACK_BY_ID = new Map(BOARD_PACKS.map((pack) => [pack.id, pack]));

export const ASSEMBLY_PRESETS: AssemblyPreset[] = [
  {
    id: 'stm32-2wd',
    name: 'STM32 二驱循迹小车',
    description: 'Blue Pill + TB6612 + 5 路红外 + HC-05，3S 电池供电，按真实尺寸排布。',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [
      { packId: 'bluepill', x: -40, z: 26 },
      { packId: 'ir5-tcrt5000', x: 0, z: 66 },
      { packId: 'tb6612', x: 38, z: 30 },
      { packId: 'hc05', x: 38, z: 8 },
      { packId: 'battery-3s', x: 0, z: -42 },
      { packId: 'buck-lm2596', x: 44, z: -40, rotation: 90 },
      { packId: 'motor-ga25', x: -33, z: 0, rotation: 90, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-left' },
      { packId: 'motor-ga25', x: 33, z: 0, rotation: 90, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-right' },
    ],
    connections: [
      { id: 'ir1', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, signal: 'sensor.ir1', color: '#65d6c2', mode: 'ADC1_IN0' },
      { id: 'ir2', net: 'NET_IR_2', kind: 'analog', from: { packId: 'bluepill', pin: 'PA1' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, signal: 'sensor.ir2', color: '#65d6c2', mode: 'ADC1_IN1' },
      { id: 'ir3', net: 'NET_IR_3', kind: 'analog', from: { packId: 'bluepill', pin: 'PA2' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT3' }, signal: 'sensor.ir3', color: '#65d6c2', mode: 'ADC1_IN2' },
      { id: 'ir4', net: 'NET_IR_4', kind: 'analog', from: { packId: 'bluepill', pin: 'PA3' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT4' }, signal: 'sensor.ir4', color: '#65d6c2', mode: 'ADC1_IN3' },
      { id: 'ir5', net: 'NET_IR_5', kind: 'analog', from: { packId: 'bluepill', pin: 'PA4' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT5' }, signal: 'sensor.ir5', color: '#65d6c2', mode: 'ADC1_IN4' },
      { id: 'pwm-left', net: 'NET_PWM_L', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'tb6612', pin: 'PWMA' }, signal: 'motor.leftPwm', color: '#d88b7e', mode: 'TIM1_CH1' },
      { id: 'pwm-right', net: 'NET_PWM_R', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA11' }, to: { packId: 'tb6612', pin: 'PWMB' }, signal: 'motor.rightPwm', color: '#d88b7e', mode: 'TIM1_CH4' },
      { id: 'enc-la', net: 'NET_ENC_LA', kind: 'digital', from: { packId: 'bluepill', pin: 'PB6' }, to: { packId: 'motor-ga25', pin: 'A' }, signal: 'motor.leftSpeed', color: '#75a7e8', mode: 'TIM4_CH1' },
      { id: 'enc-lb', net: 'NET_ENC_LB', kind: 'digital', from: { packId: 'bluepill', pin: 'PB7' }, to: { packId: 'motor-ga25', pin: 'B' }, color: '#75a7e8', mode: 'TIM4_CH2' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', note: '主控 TX 接模块 RXD', mode: 'USART1_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', note: '主控 RX 接模块 TXD', mode: 'USART1_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-driver', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-5v', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
    ],
    notes: [
      '底板 120 × 160 mm，所有上板部件均在板内且间隙 ≥ 2 mm。',
      '电机与车轮装在底板下方，轮心距约 156 mm（轮心 |x| ≈ 78 mm）。',
      '红外阵列前置 66 mm，探头离地距离由铜柱高度决定，建议 10 mm。',
    ],
  },
  {
    id: 'stm32-4wd',
    name: 'STM32 四驱循迹小车',
    description: '同一块 120 × 160 底板换成四驱：前后桥共四个 GA25 电机，同侧前后并联到 TB6612 的一路，编码器只接后桥左侧。',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [
      { packId: 'bluepill', x: -40, z: 26 },
      { packId: 'ir5-tcrt5000', x: 0, z: 66 },
      { packId: 'tb6612', x: 38, z: 30 },
      { packId: 'hc05', x: 38, z: 8 },
      { packId: 'battery-3s', x: 0, z: -42 },
      { packId: 'buck-lm2596', x: 44, z: -40, rotation: 90 },
      { packId: 'motor-ga25', x: -33, z: -40, rotation: 90, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-left' },
      { packId: 'motor-ga25', x: 33, z: -40, rotation: 90, layer: 'bottom', allowOffPlate: true },
      { packId: 'motor-ga25', x: -33, z: 40, rotation: 90, layer: 'bottom', allowOffPlate: true },
      { packId: 'motor-ga25', x: 33, z: 40, rotation: 90, layer: 'bottom', allowOffPlate: true },
    ],
    connections: [
      { id: 'ir1', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, signal: 'sensor.ir1', color: '#65d6c2', mode: 'ADC1_IN0' },
      { id: 'ir2', net: 'NET_IR_2', kind: 'analog', from: { packId: 'bluepill', pin: 'PA1' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, signal: 'sensor.ir2', color: '#65d6c2', mode: 'ADC1_IN1' },
      { id: 'ir3', net: 'NET_IR_3', kind: 'analog', from: { packId: 'bluepill', pin: 'PA2' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT3' }, signal: 'sensor.ir3', color: '#65d6c2', mode: 'ADC1_IN2' },
      { id: 'ir4', net: 'NET_IR_4', kind: 'analog', from: { packId: 'bluepill', pin: 'PA3' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT4' }, signal: 'sensor.ir4', color: '#65d6c2', mode: 'ADC1_IN3' },
      { id: 'ir5', net: 'NET_IR_5', kind: 'analog', from: { packId: 'bluepill', pin: 'PA4' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT5' }, signal: 'sensor.ir5', color: '#65d6c2', mode: 'ADC1_IN4' },
      { id: 'pwm-left', net: 'NET_PWM_L', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'tb6612', pin: 'PWMA' }, signal: 'motor.leftPwm', color: '#d88b7e', mode: 'TIM1_CH1', note: '左前 + 左后并联' },
      { id: 'pwm-right', net: 'NET_PWM_R', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA11' }, to: { packId: 'tb6612', pin: 'PWMB' }, signal: 'motor.rightPwm', color: '#d88b7e', mode: 'TIM1_CH4', note: '右前 + 右后并联' },
      { id: 'enc-la', net: 'NET_ENC_LA', kind: 'digital', from: { packId: 'bluepill', pin: 'PB6' }, to: { packId: 'motor-ga25', pin: 'A' }, signal: 'motor.leftSpeed', color: '#75a7e8', mode: 'TIM4_CH1', note: '只接后桥左侧编码器' },
      { id: 'enc-lb', net: 'NET_ENC_LB', kind: 'digital', from: { packId: 'bluepill', pin: 'PB7' }, to: { packId: 'motor-ga25', pin: 'B' }, color: '#75a7e8', mode: 'TIM4_CH2' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', note: '主控 TX 接模块 RXD', mode: 'USART1_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', note: '主控 RX 接模块 TXD', mode: 'USART1_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-driver', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-5v', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
    ],
    notes: [
      '四驱共用一块 TB6612：左前 + 左后并到 AO1/AO2，右前 + 右后并到 BO1/BO2，单路电流约 0.6 A，在 1.2 A 连续范围内。',
      '前桥电机没有编码器接线，测速只来自后桥左侧；需要四轮独立测速时改成两块驱动或换带双编码器的底盘。',
      '前后轮心距 80 mm，65 mm 轮径留出 15 mm 间隙；原地转向时四轮反向，注意轮胎打滑。',
    ],
  },
  {
    id: 'stm32-4wd-tt',
    name: 'STM32 四驱 TT 底盘',
    description: '最常见的 TT 电机四驱套件：190 × 130 底板、四个 TT 电机、一块 TB6612，无编码器，接线表只记录主控到驱动的信号与供电。',
    plate: { packId: 'chassis-4wd-tt', width: 190, depth: 130, thickness: 3 },
    placements: [
      { packId: 'ir5-tcrt5000', x: 0, z: 48 },
      { packId: 'battery-3s', x: -52, z: -30, rotation: 90 },
      { packId: 'bluepill', x: 30, z: -18 },
      { packId: 'tb6612', x: 30, z: 25 },
      { packId: 'hc05', x: 65, z: -40 },
      { packId: 'buck-lm2596', x: 65, z: 15, rotation: 90 },
      { packId: 'motor-tt', x: -52, z: 35, layer: 'bottom', allowOffPlate: true },
      { packId: 'motor-tt', x: -52, z: -35, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-left' },
      { packId: 'motor-tt', x: 52, z: 35, layer: 'bottom', allowOffPlate: true },
      { packId: 'motor-tt', x: 52, z: -35, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-right' },
    ],
    connections: [
      { id: 'ir1', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, signal: 'sensor.ir1', color: '#65d6c2', mode: 'ADC1_IN0' },
      { id: 'ir2', net: 'NET_IR_2', kind: 'analog', from: { packId: 'bluepill', pin: 'PA1' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, signal: 'sensor.ir2', color: '#65d6c2', mode: 'ADC1_IN1' },
      { id: 'ir3', net: 'NET_IR_3', kind: 'analog', from: { packId: 'bluepill', pin: 'PA2' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT3' }, signal: 'sensor.ir3', color: '#65d6c2', mode: 'ADC1_IN2' },
      { id: 'ir4', net: 'NET_IR_4', kind: 'analog', from: { packId: 'bluepill', pin: 'PA3' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT4' }, signal: 'sensor.ir4', color: '#65d6c2', mode: 'ADC1_IN3' },
      { id: 'ir5', net: 'NET_IR_5', kind: 'analog', from: { packId: 'bluepill', pin: 'PA4' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT5' }, signal: 'sensor.ir5', color: '#65d6c2', mode: 'ADC1_IN4' },
      { id: 'pwm-left', net: 'NET_PWM_L', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'tb6612', pin: 'PWMA' }, signal: 'motor.leftPwm', color: '#d88b7e', mode: 'TIM1_CH1', note: '左前 + 左后两台 TT 并联' },
      { id: 'pwm-right', net: 'NET_PWM_R', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA11' }, to: { packId: 'tb6612', pin: 'PWMB' }, signal: 'motor.rightPwm', color: '#d88b7e', mode: 'TIM1_CH4', note: '右前 + 右后两台 TT 并联' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', note: '主控 TX 接模块 RXD', mode: 'USART1_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', note: '主控 RX 接模块 TXD', mode: 'USART1_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-driver', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-5v', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
    ],
    notes: [
      'TT 电机没有编码器，四驱只能开环跑；需要测速时换 GA25 或加码盘。',
      '四个 TT 电机两两并联，堵转电流会超过 TB6612 单路 1.2 A，实测前先把 PWM 上限压到 60% 左右。',
      '电机线直接接驱动输出端，接线表不记录它们，避免把“电机线”误当成信号网络。',
    ],
  },
  {
    id: 'stm32-pan-tilt',
    name: 'STM32 云台测距',
    description: '单轴舵机云台 + 超声波 + OLED + 蓝牙：在一块 120 × 160 底板上验证舵机转动、超声波测距与屏幕显示。',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [
      { packId: 'bluepill', x: -38, z: 40 },
      { packId: 'battery-3s', x: -20, z: -50, rotation: 90 },
      { packId: 'buck-lm2596', x: 40, z: -35, rotation: 90 },
      { packId: 'sg90', x: 10, z: 50 },
      { packId: 'hc-sr04', x: 30, z: 70 },
      { packId: 'oled-096', x: 0, z: 0 },
      { packId: 'hc05', x: 35, z: 10 },
    ],
    connections: [
      { id: 'pan-pwm', net: 'NET_SERVO_PAN', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'sg90', pin: 'PWM' }, signal: 'servo.pan', color: '#d88b7e', mode: 'TIM1_CH1', note: '50 Hz，0.5–2.5 ms 脉宽' },
      { id: 'sonar-trig', net: 'NET_SONAR_TRIG', kind: 'digital', from: { packId: 'bluepill', pin: 'PB5' }, to: { packId: 'hc-sr04', pin: 'TRIG' }, color: '#65d6c2', note: '10 µs 高脉冲触发' },
      { id: 'sonar-echo', net: 'NET_SONAR_ECHO', kind: 'digital', from: { packId: 'hc-sr04', pin: 'ECHO' }, to: { packId: 'bluepill', pin: 'PA6' }, signal: 'sensor.distance', color: '#a6c878', attenuation: 0.6, note: '回响 5 V，经 1 k / 1.5 k 分压到约 3 V 再进 PA6' },
      { id: 'oled-scl', net: 'NET_I2C_SCL', kind: 'digital', from: { packId: 'bluepill', pin: 'PB6' }, to: { packId: 'oled-096', pin: 'SCL' }, color: '#75a7e8', mode: 'I2C1_SCL' },
      { id: 'oled-sda', net: 'NET_I2C_SDA', kind: 'digital', from: { packId: 'bluepill', pin: 'PB7' }, to: { packId: 'oled-096', pin: 'SDA' }, color: '#75a7e8', mode: 'I2C1_SDA' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', mode: 'USART1_TX', note: '主控 TX 接模块 RXD' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', mode: 'USART1_RX', note: '主控 RX 接模块 TXD' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-mcu', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'buck-servo', net: 'NET_5V_SERVO', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'sg90', pin: 'VCC' }, color: '#daa25e', voltage: 5, note: '舵机启动电流大，单独走线避免拉低主控' },
      { id: 'buck-sonar', net: 'NET_5V_SONAR', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'hc-sr04', pin: 'VCC' }, color: '#daa25e', voltage: 5 },
      { id: 'buck-bt', net: 'NET_5V_BT', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'hc05', pin: 'VCC' }, color: '#daa25e', voltage: 5 },
      { id: 'oled-3v3', net: 'NET_3V3', kind: 'power', from: { packId: 'bluepill', pin: '3V3' }, to: { packId: 'oled-096', pin: 'VCC' }, color: '#daa25e', voltage: 3.3 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
      { id: 'gnd-servo', net: 'NET_GND_SERVO', kind: 'ground', from: { packId: 'sg90', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-sonar', net: 'NET_GND_SONAR', kind: 'ground', from: { packId: 'hc-sr04', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-bt', net: 'NET_GND_BT', kind: 'ground', from: { packId: 'hc05', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-oled', net: 'NET_GND_OLED', kind: 'ground', from: { packId: 'oled-096', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
    ],
    notes: [
      '单轴云台只转方位；需要俯仰时再加一台舵机，把第二台标到上层并单独走 5 V 与地。',
      '超声波 ECHO 是 5 V 输出，接 PA6 前建议 1 k / 2 k 分压，模型里的电平检查按 5 V 容限放行。',
      '舵机与主控共用 5 V 时启动瞬间会拉低电压，接线时让舵机电源线直接从降压模块出。',
    ],
  },
  {
    id: 'stm32-pan-tilt-2axis',
    name: 'STM32 双轴云台',
    description: '方位 + 俯仰两台舵机叠层安装，超声波跟着抬头低头：验证双轴扫描与测距联动。',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [
      { packId: 'bluepill', x: -38, z: 40 },
      { packId: 'battery-3s', x: -20, z: -50, rotation: 90 },
      { packId: 'buck-lm2596', x: 40, z: -35, rotation: 90 },
      { packId: 'hc05', x: 35, z: 10 },
      { packId: 'sg90', x: 10, z: 50, moduleId: 'servo-pan' },
      { packId: 'sg90-b', x: 10, z: 50, stackLevel: 1, moduleId: 'servo-tilt' },
      { packId: 'hc-sr04', x: 30, z: 70, stackLevel: 1 },
    ],
    connections: [
      { id: 'pan-pwm', net: 'NET_SERVO_PAN', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'sg90', pin: 'PWM' }, signal: 'servo.pan', color: '#d88b7e', mode: 'TIM1_CH1' },
      { id: 'tilt-pwm', net: 'NET_SERVO_TILT', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA11' }, to: { packId: 'sg90-b', pin: 'PWM' }, signal: 'servo.tilt', color: '#d88b7e', mode: 'TIM1_CH4', note: '两路 PWM 共用定时器，频率一致' },
      { id: 'sonar-trig', net: 'NET_SONAR_TRIG', kind: 'digital', from: { packId: 'bluepill', pin: 'PB5' }, to: { packId: 'hc-sr04', pin: 'TRIG' }, color: '#65d6c2' },
      { id: 'sonar-echo', net: 'NET_SONAR_ECHO', kind: 'digital', from: { packId: 'hc-sr04', pin: 'ECHO' }, to: { packId: 'bluepill', pin: 'PA6' }, signal: 'sensor.distance', color: '#a6c878', attenuation: 0.6, note: '回响 5 V，经 1 k / 1.5 k 分压到约 3 V 再进 PA6' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', mode: 'USART1_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', mode: 'USART1_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-mcu', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'buck-pan', net: 'NET_5V_PAN', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'sg90', pin: 'VCC' }, color: '#daa25e', voltage: 5 },
      { id: 'buck-tilt', net: 'NET_5V_TILT', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'sg90-b', pin: 'VCC' }, color: '#daa25e', voltage: 5, note: '两台舵机别串在同一根杜邦线上' },
      { id: 'buck-sonar', net: 'NET_5V_SONAR', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'hc-sr04', pin: 'VCC' }, color: '#daa25e', voltage: 5 },
      { id: 'buck-bt', net: 'NET_5V_BT', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'hc05', pin: 'VCC' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
      { id: 'gnd-pan', net: 'NET_GND_PAN', kind: 'ground', from: { packId: 'sg90', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-tilt', net: 'NET_GND_TILT', kind: 'ground', from: { packId: 'sg90-b', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-sonar', net: 'NET_GND_SONAR', kind: 'ground', from: { packId: 'hc-sr04', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
      { id: 'gnd-bt', net: 'NET_GND_BT', kind: 'ground', from: { packId: 'hc05', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
    ],
    notes: [
      '俯仰舵机装在方位舵机的支架上，装配里标为叠层 1，所以不与下方舵机判重叠；实物需要舵机支架或 3D 打印件。',
      '两台舵机同时动作时电流可达 1.5 A，降压模块要留余量，并在舵机电源端并 470 µF 以上的电容。',
      '超声波装在俯仰端，转动时要留出线缆余量，避免拉到 ECHO 线。',
    ],
  },
  {
    id: 'stm32-mecanum',
    name: 'STM32 麦轮底盘',
    description: 'TT 四驱底盘换 60 mm 麦轮，用两块 TB6612 做四路独立驱动：可验证前后、原地转与横移。',
    plate: { packId: 'chassis-4wd-tt', width: 190, depth: 130, thickness: 3 },
    placements: [
      { packId: 'ir5-tcrt5000', x: 0, z: 48 },
      { packId: 'battery-3s', x: -52, z: -30, rotation: 90 },
      { packId: 'bluepill', x: 0, z: -38 },
      { packId: 'tb6612', x: 30, z: 25 },
      { packId: 'tb6612-b', x: 30, z: -35 },
      { packId: 'hc05', x: 65, z: -40 },
      { packId: 'buck-lm2596', x: 65, z: 15, rotation: 90 },
      { packId: 'motor-tt', x: -52, z: 35, layer: 'bottom', allowOffPlate: true, wheelPackId: 'wheel-mecanum-60' },
      { packId: 'motor-tt', x: -52, z: -35, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-left', wheelPackId: 'wheel-mecanum-60' },
      { packId: 'motor-tt', x: 52, z: 35, layer: 'bottom', allowOffPlate: true, wheelPackId: 'wheel-mecanum-60' },
      { packId: 'motor-tt', x: 52, z: -35, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-right', wheelPackId: 'wheel-mecanum-60' },
    ],
    connections: [
      { id: 'ir1', net: 'NET_IR_1', kind: 'analog', from: { packId: 'bluepill', pin: 'PA0' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, signal: 'sensor.ir1', color: '#65d6c2', mode: 'ADC1_IN0' },
      { id: 'ir2', net: 'NET_IR_2', kind: 'analog', from: { packId: 'bluepill', pin: 'PA1' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, signal: 'sensor.ir2', color: '#65d6c2', mode: 'ADC1_IN1' },
      { id: 'ir3', net: 'NET_IR_3', kind: 'analog', from: { packId: 'bluepill', pin: 'PA2' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT3' }, signal: 'sensor.ir3', color: '#65d6c2', mode: 'ADC1_IN2' },
      { id: 'ir4', net: 'NET_IR_4', kind: 'analog', from: { packId: 'bluepill', pin: 'PA3' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT4' }, signal: 'sensor.ir4', color: '#65d6c2', mode: 'ADC1_IN3' },
      { id: 'ir5', net: 'NET_IR_5', kind: 'analog', from: { packId: 'bluepill', pin: 'PA4' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT5' }, signal: 'sensor.ir5', color: '#65d6c2', mode: 'ADC1_IN4' },
      { id: 'pwm-fl', net: 'NET_PWM_FL', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA8' }, to: { packId: 'tb6612', pin: 'PWMA' }, signal: 'motor.leftPwm', color: '#d88b7e', mode: 'TIM1_CH1', note: '左前轮（第一块驱动 A 路）' },
      { id: 'pwm-fr', net: 'NET_PWM_FR', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA11' }, to: { packId: 'tb6612', pin: 'PWMB' }, signal: 'motor.rightPwm', color: '#d88b7e', mode: 'TIM1_CH4', note: '右前轮（第一块驱动 B 路）' },
      { id: 'pwm-rl', net: 'NET_PWM_RL', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA6' }, to: { packId: 'tb6612-b', pin: 'PWMA' }, signal: 'motor.rearLeftPwm', color: '#d88b7e', mode: 'TIM3_CH1', note: '左后轮（第二块驱动 A 路）' },
      { id: 'pwm-rr', net: 'NET_PWM_RR', kind: 'pwm', from: { packId: 'bluepill', pin: 'PA7' }, to: { packId: 'tb6612-b', pin: 'PWMB' }, signal: 'motor.rearRightPwm', color: '#d88b7e', mode: 'TIM3_CH2', note: '右后轮（第二块驱动 B 路）' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA9' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', note: '主控 TX 接模块 RXD', mode: 'USART1_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'bluepill', pin: 'PA10' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', note: '主控 RX 接模块 TXD', mode: 'USART1_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'bluepill', pin: 'PB0' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_IN8' },
      { id: 'vbat-driver-a', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-driver-b', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612-b', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-5v', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'bluepill', pin: '5V' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'bluepill', pin: 'G' }, color: '#6f7c79' },
      { id: 'gnd-driver-b', net: 'NET_GND_B', kind: 'ground', from: { packId: 'tb6612-b', pin: 'GND' }, to: { packId: 'battery-3s', pin: 'B-' }, color: '#6f7c79' },
    ],
    notes: [
      '四路独立驱动：左前 PA8、右前 PA11、左后 PA6、右后 PA7，横移时四轮按 X 型分配正反转。',
      '两块 TB6612 都要接 VM 并把 STBY 拉高，否则电机不转但 PWM 一切正常，很容易误判为接线错误。',
      '麦轮左右辊子必须镜像；装反会出现“前进时斜着走”。',
      '启动电流比普通轮高，先把 PWM 上限设到 70% 观察。',
    ],
  },
  {
    id: 'esp32-2wd',    name: 'ESP32 二驱循迹小车',
    description: '把主控换成 ESP32 DevKit，引脚映射随之改变，用于验证多主控装配与“换主控不用改模型”。',
    plate: { packId: 'chassis-2wd', width: 120, depth: 160, thickness: 3 },
    placements: [
      { packId: 'esp32-devkit', x: -42, z: 26, rotation: 0 },
      { packId: 'ir5-tcrt5000', x: 0, z: 66 },
      { packId: 'tb6612', x: 38, z: 30 },
      { packId: 'hc05', x: 38, z: 8 },
      { packId: 'battery-3s', x: 0, z: -42 },
      { packId: 'buck-lm2596', x: 44, z: -40, rotation: 90 },
      { packId: 'motor-ga25', x: -33, z: 0, rotation: 90, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-left' },
      { packId: 'motor-ga25', x: 33, z: 0, rotation: 90, layer: 'bottom', allowOffPlate: true, moduleId: 'motor-right' },
    ],
    connections: [
      { id: 'ir1', net: 'NET_IR_1', kind: 'analog', from: { packId: 'esp32-devkit', pin: '32' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT1' }, signal: 'sensor.ir1', color: '#65d6c2', mode: 'ADC1_CH4' },
      { id: 'ir2', net: 'NET_IR_2', kind: 'analog', from: { packId: 'esp32-devkit', pin: '33' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT2' }, signal: 'sensor.ir2', color: '#65d6c2', mode: 'ADC1_CH5' },
      { id: 'ir3', net: 'NET_IR_3', kind: 'analog', from: { packId: 'esp32-devkit', pin: '34' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT3' }, signal: 'sensor.ir3', color: '#65d6c2', mode: 'ADC1_CH6' },
      { id: 'ir4', net: 'NET_IR_4', kind: 'analog', from: { packId: 'esp32-devkit', pin: '35' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT4' }, signal: 'sensor.ir4', color: '#65d6c2', mode: 'ADC1_CH7' },
      { id: 'ir5', net: 'NET_IR_5', kind: 'analog', from: { packId: 'esp32-devkit', pin: '36' }, to: { packId: 'ir5-tcrt5000', pin: 'OUT5' }, signal: 'sensor.ir5', color: '#65d6c2', mode: 'ADC1_CH0' },
      { id: 'pwm-left', net: 'NET_PWM_L', kind: 'pwm', from: { packId: 'esp32-devkit', pin: '25' }, to: { packId: 'tb6612', pin: 'PWMA' }, signal: 'motor.leftPwm', color: '#d88b7e', mode: 'LEDC_CH0' },
      { id: 'pwm-right', net: 'NET_PWM_R', kind: 'pwm', from: { packId: 'esp32-devkit', pin: '26' }, to: { packId: 'tb6612', pin: 'PWMB' }, signal: 'motor.rightPwm', color: '#d88b7e', mode: 'LEDC_CH1' },
      { id: 'enc-la', net: 'NET_ENC_LA', kind: 'digital', from: { packId: 'esp32-devkit', pin: '18' }, to: { packId: 'motor-ga25', pin: 'A' }, signal: 'motor.leftSpeed', color: '#75a7e8', mode: 'GPIO_INPUT' },
      { id: 'enc-lb', net: 'NET_ENC_LB', kind: 'digital', from: { packId: 'esp32-devkit', pin: '19' }, to: { packId: 'motor-ga25', pin: 'B' }, color: '#75a7e8', mode: 'GPIO_INPUT' },
      { id: 'uart-tx', net: 'NET_BT_RX', kind: 'uart', from: { packId: 'esp32-devkit', pin: '17' }, to: { packId: 'hc05', pin: 'RXD' }, color: '#c69bd7', mode: 'UART2_TX' },
      { id: 'uart-rx', net: 'NET_BT_TX', kind: 'uart', from: { packId: 'esp32-devkit', pin: '16' }, to: { packId: 'hc05', pin: 'TXD' }, signal: 'link.rssi', color: '#c69bd7', mode: 'UART2_RX' },
      { id: 'vbat-sense', net: 'NET_VBAT_SENSE', kind: 'analog', from: { packId: 'esp32-devkit', pin: '39' }, to: { packId: 'battery-3s', pin: 'DIV' }, signal: 'power.voltage', color: '#a6c878', mode: 'ADC1_CH3' },
      { id: 'vbat-driver', net: 'NET_VM', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'tb6612', pin: 'VM' }, color: '#d66f62' },
      { id: 'vbat-buck', net: 'NET_VIN', kind: 'power', from: { packId: 'battery-3s', pin: 'B+' }, to: { packId: 'buck-lm2596', pin: 'IN+' }, color: '#d66f62' },
      { id: 'buck-5v', net: 'NET_5V', kind: 'power', from: { packId: 'buck-lm2596', pin: 'OUT+' }, to: { packId: 'esp32-devkit', pin: 'VIN' }, color: '#daa25e', voltage: 5 },
      { id: 'gnd-main', net: 'NET_GND', kind: 'ground', from: { packId: 'battery-3s', pin: 'B-' }, to: { packId: 'esp32-devkit', pin: 'GND' }, color: '#6f7c79' },
    ],
    notes: [
      '主控换成 ESP32 后底板与外围件完全复用，只有引脚映射变化。',
      'GPIO34–36 只能输入，正好用于模拟采样。',
      '5 V 供电经 VIN 进入板载稳压，注意不能用 3V3 脚反灌。',
    ],
  },
];

export const PRESET_BY_ID = new Map(ASSEMBLY_PRESETS.map((preset) => [preset.id, preset]));

/** 底板上的部件模块 id 集合，用于“未接线”检查。 */
export const WIRELESS_REQUIRED_CATEGORIES: PackCategory[] = ['controller', 'driver', 'sensor', 'communication', 'power', 'actuator'];
