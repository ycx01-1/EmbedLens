import { fallbackPinPlan, indexPinPlan, indexSignals, type PinExpectation } from './pinPlan';
import type { Diagnostic, TelemetryFrame } from '../types/telemetry';

function signal(frame: TelemetryFrame, key: string): number {
  return frame.signals[key] ?? Number.NaN;
}

function fixed(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '无数据';
}

export function runDiagnostics(
  frame: TelemetryFrame,
  history: TelemetryFrame[],
  linkStale = false,
  plan: PinExpectation[] = fallbackPinPlan(),
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const planByPin = indexPinPlan(plan);
  const planBySignal = indexSignals(plan);
  const add = (diagnostic: Omit<Diagnostic, 'timestamp'>) => {
    diagnostics.push({ ...diagnostic, timestamp: frame.timestamp });
  };

  for (let index = 1; index <= 5; index += 1) {
    const key = `sensor.ir${index}`;
    const value = signal(frame, key);
    if (!Number.isFinite(value) || value < 0) {
      const expected = planBySignal.get(key);
      add({
        id: `ir-${index}-invalid`,
        ruleId: 'sensor.invalid-sample',
        moduleId: 'ir-array',
        pinId: expected?.id,
        severity: 'critical',
        title: `IR${index} 采样无效，优先检查该通道`,
        summary: '固件正在上报无效采样码。断连、供电异常、传感器损坏均可能产生这一现象，当前证据尚不能唯一确定物理原因。',
        evidence: [
          `${key} = ${fixed(value, 0)}（协议约定 -1 为无效采样）`,
          expected ? `装配期望接线：${expected.net} → ${expected.id}` : '当前装配未登记该通道的接线',
          `设备序列 #${frame.sequence}`,
        ],
        confidence: 0.93,
        nextSteps: [
          `测量 IR${index} 输出脚到 ${expected?.id ?? `PA${index - 1}`} 是否导通，并确认供电与地`,
          '用万用表观察传感器输出是否随黑白表面变化',
          '若输出正常，检查 ADC 通道配置与固件无效值判断条件',
        ],
      });
    }
  }

  // 五路同时贴住量程（全 0 或全满）：供电/地断开和整车压在白纸/黑线上都会这样，不能只凭遥测定因。
  const irWindow = history.filter((item) => frame.timestamp - item.timestamp <= 800);
  if (irWindow.length >= 8) {
    const rows = irWindow.map((item) => Array.from({ length: 5 }, (_, index) => signal(item, `sensor.ir${index + 1}`)));
    const allValid = rows.every((row) => row.every((value) => Number.isFinite(value) && value >= 0));
    const railedHigh = allValid && rows.every((row) => row.every((value) => value > 3900));
    const railedLow = allValid && rows.every((row) => row.every((value) => value < 150));
    if (railedHigh || railedLow) {
      const sample = Array.from({ length: 5 }, (_, index) => signal(frame, `sensor.ir${index + 1}`));
      add({
        id: 'ir-array-railed',
        ruleId: 'sensor.array-railed',
        moduleId: 'ir-array',
        pinId: planBySignal.get('sensor.ir1')?.id ?? 'PA0',
        severity: 'warning',
        title: `五路红外读数同时贴在${railedHigh ? '满量程' : '零位'}`,
        summary: `最近 ${irWindow.length} 帧五路采样全部${railedHigh ? '接近 4095' : '接近 0'}。传感器供电/地断开时输出会恒定在轨上；整车压在全白或全黑表面也会出现同样读数，仅凭遥测无法区分这两种情况。`,
        evidence: [
          `最近 ${irWindow.length} 帧五路采样均在 ${railedHigh ? '3900 以上' : '150 以下'}`,
          `当前五路读数：${sample.map((value) => fixed(value, 0)).join(' / ')}`,
          '五路同时异常而不是单路，说明共性问题（供电、地、ADC 基准或整车位置）比单个传感器损坏更可能',
        ],
        confidence: 0.74,
        nextSteps: [
          '先把小车抬离赛道再观察读数：仍是轨上/轨下满值，说明问题在传感器供电、地或 ADC 基准',
          '测量红外模块 VCC 与 GND 是否 3.3 V 且与主控共地',
          '若抬离后读数正常，检查赛道表面与传感器安装高度',
        ],
      });
    }
  }

  for (const pin of frame.pins) {
    const expected = planByPin.get(pin.id);
    if (!expected?.expectedMode || pin.mode === expected.expectedMode) continue;
    add({
      id: `pin-${pin.id}-mode`,
      ruleId: 'pin.mode-mismatch',
      moduleId: expected.moduleId,
      pinId: pin.id,
      severity: 'critical',
      title: `${pin.id} 外设配置与预期接线冲突`,
      summary: `${pin.id} 当前为 ${pin.mode}，但${expected.moduleName}的${expected.function}需要 ${expected.expectedMode}。这是已确认的配置不一致，不等同于已确认物理错连。`,
      evidence: [`预期 ${expected.expectedMode}`, `实际上报 ${pin.mode}`, `对应网络 ${expected.net}`],
      confidence: 0.99,
      nextSteps: [
        `在主控工程（CubeMX / ESP-IDF）中把 ${pin.id} 恢复为 ${expected.expectedMode}`,
        '重新生成代码后确认用户代码未再次修改该引脚',
        '若必须保留当前配置，更新装配接线预期并重新分配冲突信号',
      ],
    });
  }

  // 装配要求上报的引脚没有出现在遥测里：固件未实现上报，或该路外设根本没初始化。
  const reportedIds = new Set(frame.pins.map((pin) => pin.id));
  const matchedPins = plan.filter((pin) => reportedIds.has(pin.id)).length;
  const planUnmatched = plan.length > 0 && frame.pins.length > 0 && matchedPins === 0;
  if (planUnmatched) {
    add({
      id: 'pin-plan-unmatched',
      ruleId: 'pin.plan-unmatched',
      moduleId: 'mcu',
      severity: 'warning',
      title: '设备上报的引脚与当前装配主控不一致',
      summary: `装配方案要求 ${plan[0].id} 等 ${plan.length} 个引脚，但本帧上报的是 ${frame.pins.slice(0, 3).map((pin) => pin.id).join('、')} 等。通常是装配方案与实接主控不是同一块板，或刚切换方案还未重新连接。`,
      evidence: [
        `装配期望：${plan.slice(0, 4).map((pin) => pin.id).join('、')}…`,
        `实际上报：${frame.pins.slice(0, 4).map((pin) => pin.id).join('、')}…`,
      ],
      confidence: 0.85,
      nextSteps: [
        '确认当前装配方案与手上连接的主控板一致',
        '切换装配方案后重新连接设备，让引脚下发与遥测同步',
      ],
    });
  } else {
    for (const expected of plan) {
      if (!expected.expectedMode) continue;
      if (reportedIds.has(expected.id)) continue;
      add({
        id: `pin-${expected.id}-missing`,
        ruleId: 'pin.not-reported',
        moduleId: expected.moduleId,
        pinId: expected.id,
        severity: 'warning',
        title: `${expected.id} 未出现在引脚遥测中`,
        summary: `装配要求 ${expected.id} 承担 ${expected.function}（${expected.net}），但本帧没有该引脚的状态。可能是固件没有上报，也可能是该外设尚未初始化。`,
        evidence: [`本帧上报 ${frame.pins.length} 个引脚`, `缺少 ${expected.id}（期望 ${expected.expectedMode}）`],
        confidence: 0.78,
        nextSteps: [
          `在固件的遥测打包里加入 ${expected.id} 的当前模式`,
          '检查该外设初始化是否被条件编译或错误分支跳过',
          '若这一路暂时不用，先在装配接线里移除，避免规则告警干扰',
        ],
      });
    }
  }

  // 装配要求产生的遥测信号没有出现（IR 无效值已由上面的规则覆盖）。
  for (const expected of plan) {
    if (!expected.signal || expected.signal.startsWith('sensor.ir')) continue;
    if (expected.signal in frame.signals) continue;
    add({
      id: `signal-${expected.signal}-missing`,
      ruleId: 'signal.not-reported',
      moduleId: expected.moduleId,
      pinId: expected.id,
      severity: 'info',
      title: `${expected.signal} 未上报`,
      summary: `装配中 ${expected.net} 使用 ${expected.id} 采集，但本帧没有对应信号。固件可能尚未实现该遥测，或采集任务被跳过。`,
      evidence: [`期望信号 ${expected.signal}`, `来源 ${expected.id} → ${expected.moduleName}`],
      confidence: 0.7,
      nextSteps: ['确认固件是否打包该信号', '若该路尚未启用，可从装配接线中移除'],
    });
  }

  const stallWindow = history.filter((item) => frame.timestamp - item.timestamp <= 800);

  // 两侧电机都检查：持续有驱动无转速 = 堵转/断线；驱动为正而速度为负 = 编码器或电机线接反。
  const motors = [
    { side: 'left', label: '左', moduleId: 'motor-left', pwm: 'motor.leftPwm', speed: 'motor.leftSpeed', fallbackPin: 'PB6' },
    { side: 'right', label: '右', moduleId: 'motor-right', pwm: 'motor.rightPwm', speed: 'motor.rightSpeed', fallbackPin: 'PB8' },
  ];
  for (const motor of motors) {
    if (stallWindow.length < 8) continue;
    const driving = stallWindow.every((item) => signal(item, motor.pwm) > 45);
    if (!driving) continue;
    const stalled = stallWindow.every((item) => Math.abs(signal(item, motor.speed)) < 0.04);
    const reversed = stallWindow.every((item) => signal(item, motor.speed) < -0.04);
    const pinId = planBySignal.get(motor.speed)?.id ?? motor.fallbackPin;

    if (stalled) {
      add({
        id: `motor-${motor.side}-stall`,
        ruleId: 'actuator.drive-without-motion',
        moduleId: motor.moduleId,
        pinId,
        severity: 'critical',
        title: `${motor.label}电机持续有驱动但无转速`,
        summary: 'PWM 与编码器反馈持续矛盾，可能涉及电机供电、驱动输出、机械堵转或编码器断连。需要分段测量才能继续缩小范围。',
        evidence: [
          `最近 ${stallWindow.length} 帧${motor.label} PWM 均大于 45%`,
          `当前${motor.label}轮速度 ${fixed(signal(frame, motor.speed), 3)} m/s`,
          `对应编码器引脚 ${pinId}`,
        ],
        confidence: 0.9,
        nextSteps: [
          '立即卸除负载并限制 PWM，避免持续堵转损坏电机或驱动器',
          '测量 TB6612 的 VM 供电和 AO1/AO2 输出是否真实存在',
          `电机能转但仍无速度时，检查 ${pinId} 所在编码器的供电、A/B 相信号和共地`,
        ],
      });
    }

    if (reversed) {
      add({
        id: `motor-${motor.side}-reversed`,
        ruleId: 'encoder.polarity-reversed',
        moduleId: motor.moduleId,
        pinId,
        severity: 'warning',
        title: `${motor.label}轮转向与编码器读数相反`,
        summary: '正 PWM 下速度反馈持续为负，最常见的是编码器 A/B 相接反或电机两根线接反。速度符号反了会让闭环控制越修越偏，属于典型错连而非传感器故障。',
        evidence: [
          `最近 ${stallWindow.length} 帧${motor.label} PWM 均大于 45%`,
          `当前${motor.label}轮速度 ${fixed(signal(frame, motor.speed), 3)} m/s（符号为负）`,
          `对应编码器引脚 ${pinId}`,
        ],
        confidence: 0.84,
        nextSteps: [
          '对调编码器 A/B 两根信号线，或在固件里把该编码器计数取反',
          '若电机本身反转，对调电机两根电源线（不要只改软件正负号掩盖接线问题）',
          '改完后低速正转，确认速度为正值再恢复闭环',
        ],
      });
    }
  }

  const voltage = signal(frame, 'power.voltage');
  if (Number.isFinite(voltage) && voltage < 10.2) {
    const critical = voltage < 9.8;
    add({
      id: 'battery-low',
      ruleId: 'power.voltage-threshold',
      moduleId: 'power',
      pinId: planBySignal.get('power.voltage')?.id ?? 'PB0',
      severity: critical ? 'critical' : 'warning',
      title: critical ? '电池电压已进入保护阈值' : '电池电压偏低',
      summary: '低电压可能导致无线掉线、ADC 基准漂移和电机驱动力不足。请先使用独立万用表复核，再决定充电或校准分压系数。',
      evidence: [`母线采样 ${fixed(voltage)} V`, `${critical ? '严重低压' : '低压'}阈值 ${critical ? '9.80' : '10.20'} V`],
      confidence: 0.86,
      nextSteps: ['用万用表测量电池端电压并与采样值比较', '确认无误后充电；若读数偏差明显，校准 PB0 分压比与 ADC 参考电压'],
    });
  }

  const rssi = signal(frame, 'link.rssi');
  if (Number.isFinite(rssi) && rssi < -82) {
    add({
      id: 'wireless-weak',
      ruleId: 'link.rssi-threshold',
      moduleId: 'wireless',
      severity: 'warning',
      title: '无线信号偏弱，运动时可能丢失数据',
      summary: '当前 RSSI 较低。先排除距离、遮挡和天线位置，再评估是否切换到 Wi-Fi 或提高遥测帧的容错能力。',
      evidence: [`RSSI ${fixed(rssi, 0)} dBm`, `链路延迟 ${fixed(signal(frame, 'link.latency'), 0)} ms`],
      confidence: 0.8,
      nextSteps: ['缩短距离并移开电池和电机对天线的遮挡', '检查丢包计数是否同步增加', '重要控制安全不能只依赖无线链路，设备端必须保留失控保护'],
    });
  }

  const loopTime = signal(frame, 'mcu.loopTime');
  if (Number.isFinite(loopTime) && loopTime > 2000) {
    add({
      id: 'control-loop-overrun',
      ruleId: 'firmware.loop-deadline',
      moduleId: 'mcu',
      severity: 'warning',
      title: '控制循环超过 2 ms 预算',
      summary: '循迹控制周期变长会降低转向响应。需要结合中断、日志和无线发送耗时继续定位。',
      evidence: [`当前循环耗时 ${fixed(loopTime, 0)} µs`, '规则预算 2,000 µs'],
      confidence: 0.82,
      nextSteps: ['暂时降低日志与遥测频率进行对比', '检查阻塞式 UART 发送和长时间中断', '记录触发前后的循环耗时并做最坏执行时间分析'],
    });
  }

  if (linkStale) {
    add({
      id: 'telemetry-stale',
      ruleId: 'link.frame-watchdog',
      moduleId: 'wireless',
      severity: 'critical',
      title: '遥测帧已停止更新',
      summary: '超过 750 ms 未收到新帧。可能是无线中断、设备复位、固件阻塞或发送任务停止，不能仅凭此现象判断某个模块断线。',
      evidence: ['主机看门狗阈值 750 ms', `最后有效序列 #${frame.sequence}`],
      confidence: 0.96,
      nextSteps: ['观察设备运行指示灯和串口日志，区分整机复位与单纯链路中断', '缩短无线距离并检查供电', '若设备仍运行，检查遥测任务是否被阻塞'],
    });
  }

  return diagnostics;
}
