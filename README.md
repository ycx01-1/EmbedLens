# EmbedLens

AI 辅助嵌入式硬件调试工作台。把串口/TCP/UDP 遥测、3D 板级视图、示波器、参数下发、编译烧录、gdb 调试和 AI 诊断放进一个桌面应用，AI 回答必须引用现场实测证据，证据不足就直说，不编。

## 为什么做

调嵌入式最耗时间的是对现场：串口日志、波形、寄存器、参数来回切窗口，AI 聊天又看不到现场。EmbedLens 让 AI 和人看同一份现场数据：最新遥测、参数、引脚采样、规则诊断先压成编号证据（E1、E2…），回答先引用编号。

## 功能

- 硬件桥进程独占串口 / TCP / UDP 句柄，渲染进程只经回环 WebSocket 收发，断线自动重连
- 实时遥测、示波器（触发、CSV 导出）、3D 视图、引脚采样
- 参数写入必须收到设备 `parameter.ack` 才算生效，主机与设备端双重限幅
- 录制入库（SQLite）、书签、倍速回放，命令与书签随录制恢复
- 代码工作台：文件树、编辑、行级 diff 预览、备份与变更记录；编译错误可点击跳源码行
- 烧录：st-flash / OpenOCD 按主控家族匹配，工具缺失只给安装指引
- 调试：gdb/MI 读寄存器与调用栈、断点/单步/监视点、RTT、CFSR/HFSR 故障解读
- SVD 外设解码：按位域拆寄存器，枚举值给名字
- 主控/探针注册表：STM32F1/F4/G0/G4/L4/H7、ESP32、RP2040 × ST-Link、CMSIS-DAP、J-Link 等
- AI 双对话：主对话推进项目，旁对话答疑；只读工具查工程，结论经人工采纳才进项目知识

## 快速开始（无硬件演示）

```bash
npm install
npm run demo
```

然后打开 http://127.0.0.1:5173 ，连接窗口选「硬件桥 → TCP 127.0.0.1:9911」，假设备会以 20 Hz 发 STM32 循迹小车遥测。演示脚本见 [DEMO.md](DEMO.md)。

桌面版：`npm run dev:desktop`。

网页演示版（模拟数据，点开即体验）：`npm run build:web` 构建静态站到 `dist-web/`，部署说明见 [WEB-DEMO.md](WEB-DEMO.md)。

## AI 配置

凭据只存在桥进程环境变量，不进前端：

```bash
EMBEDLENS_LLM_BASE_URL=https://api.example.com/v1
EMBEDLENS_LLM_MODEL=your-model
EMBEDLENS_LLM_API_KEY=your-key
```

未配置时界面明确提示，不发假回答。任何 OpenAI 兼容接口可用。

## 验证

```bash
npm test              # 单元测试
npm run verify:bridge # 无硬件端到端验证：桥、遥测、参数确认、录制回放、重连、UDP
npm run verify:hardware -- --list  # 真机自检清单；接板子后按提示跑，SKIP 不算通过
```

## 结构

- `bridge/` 硬件桥：链路、会话、录制、编译/烧录/调试、AI 助手与只读工具
- `src/` React 前端：3D 视图、示波器、面板、代码工作台
- `electron/` 桌面壳
- `firmware/` 示例固件与 SVD
- `protocol/` embedlens/1 遥测协议 schema
- `tests/` 单元测试

设计契约见 [DESIGN.md](DESIGN.md)。
