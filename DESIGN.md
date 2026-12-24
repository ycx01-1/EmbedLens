# EmbedLens 设计契约

## 设计读

读作：桌面调试仪器面向嵌入式开发者，克制、密集、状态优先的工程驾驶舱语言，倾向专业逻辑分析仪与数字孪生工作台。

## 三旋钮

- DESIGN_VARIANCE: 4
- MOTION_INTENSITY: 3
- VISUAL_DENSITY: 8

## 色彩

使用 OKLCH。背景为黑曜石色，主强调色仅使用低饱和青色；绿色表示正常，琥珀色表示警告，红色表示故障，蓝色只表示数据通道。

- base: oklch(0.145 0.012 230)
- surface: oklch(0.18 0.012 230)
- foreground: oklch(0.92 0.01 220)
- muted: oklch(0.7 0.015 220)
- accent: oklch(0.76 0.1 185)
- success: oklch(0.72 0.14 155)
- warning: oklch(0.82 0.13 85)
- danger: oklch(0.67 0.19 25)

## 字体与布局

- 界面使用系统无衬线中文字体；数字、寄存器和时间使用 JetBrains Mono 风格等宽字体。
- 字号采用 12 / 14 / 16 / 18 / 24px。
- 4px 间距刻度；圆角 4 / 8 / 12px。
- 桌面三栏工作台，中央 3D 视图占主导；底部示波器可调整高度。
- 面板主要用 1px 分隔线，不嵌套卡片，不使用图标砖块。

## 动效

仅连接状态切换、故障定位和模型选中使用 150–240ms 过渡；示波器与 3D 数据在 requestAnimationFrame 中更新，避免高频 React 重渲染。尊重 prefers-reduced-motion。

## 进程边界

- 硬件桥（`bridge/`）是唯一持有串口、TCP、UDP 句柄的进程，桌面版由 Electron 主进程启动，浏览器开发时用 `npm run bridge`。
- 渲染进程从不直接打开硬件句柄，只通过回环 WebSocket 收发原始数据行与 `bridge/1` 控制消息，因此 `embedlens/1` 校验仍然只有一份实现。
- 记录库位于 `.embedlens/recordings.db`（桌面版在 Electron userData），回放与实时链路共用同一条解析、诊断与波形路径。
- 参数写入必须收到设备 `parameter.ack` 才算生效；主机限幅与设备端限幅同时存在，界面区分「已确认」与「按设备限幅调整」。

## 开发者工作台

- 「代码」打开全屏工作台：文件树、编辑器、改动预览与「为什么这样改」三块并列，改动前先看 `+/-` 行级差异。
- 文件读写只在桥进程里做：路径必须落在项目目录内，只收文本扩展名，单文件上限 512 KB；写入用临时文件加重命名，旧版本备份到 `.embedlens/backups/`，变更记录写进 `.embedlens/change-log.json`。
- 烧录同样由桥进程调用 st-flash / OpenOCD，工具缺失时只给安装指引，不静默失败。
- 编译由 `embedlens.build.json`（优先）、Makefile 或 CMakeLists 驱动，输出逐行回传，`文件:行:列: error` 会被解析成可点击条目，点一下跳到源码那一行。
- 调试由 `embedlens.debug.json`（可选）配置主控/探针，桥用 gdb/MI 读寄存器、调用栈并暂停/继续；CFSR/HFSR/EXC_RETURN 的解读放在前端 `src/lib/faultAnalysis.ts`，桥只负责搬运原始值。
- 主控与探针是一张注册表（`bridge/targets.mjs`）：STM32F1/F4/G0/G4/L4/H7、ESP32 经典/S3/C3、RP2040，每条记录带 OpenOCD target 配置、Flash 基地址与 RAM 窗口；探针记录 ST-Link、CMSIS-DAP、J-Link、ESP-Prog、ESP32 内置 USB-JTAG 与 Black Magic Probe，并声明自己支持的主控家族。选主控 + 探针经 `buildMcuPlan` 算成 OpenOCD 参数、GDB 地址、烧录默认地址与 RTT 扫描窗口，桥和面板不再写死 STM32F1。
- `embedlens.debug.json` 里 `target` / `probe` 是首选表达；旧的 `openocdArgs` 仍然作为显式覆盖生效，避免已配置工程失效。面板切换主控会写回这两个字段并清掉旧的 `openocdArgs`（否则用户改不动），桥在写坏 JSON 时只报错不覆盖。
- Black Magic Probe 这类自带 GDB 服务的探针（`mode: gdb-server`）跳过 OpenOCD：gdb 直接连探针给出的串口/地址，再 `monitor swdp_scan` + `attach 1`；调试会话的「活着」判断相应改成「gdb 活着且（OpenOCD 在或探针自带服务）」。
- 烧录工具按主控家族匹配：st-flash 只写 STM32，ESP32 / RP2040 走 OpenOCD；面板只列当前主控能用的工具，工具缺失或都不兼容时显示原因而不是给一条假命令。烧录地址留空时按主控的 Flash 基地址走。
- 外设寄存器按 CMSIS-SVD 解码：`bridge/svd.mjs` 解析 peripheral / register / field / enumeratedValues 与 `derivedFrom` 继承，`debug.svd` 只回外设摘要，点开某个外设后 `debug.peripheral` 才逐寄存器读值（gdb `-data-evaluate-expression`）并按位域拆开、命中枚举时给出名字。SVD 优先取 `embedlens.debug.json` 的 `svd` 字段，否则自动用项目根目录第一个 `.svd`；没有文件时给「放一个 .svd 或写配置」的指引，不假装没有外设。仓库带一份精简的 `firmware/stm32f103_line_car.svd`，只覆盖循迹小车用到的 RCC / AFIO / GPIOA-C / TIM2-4 / ADC1 / USART1，地址与位域按 RM0008 编写，未在真实芯片上逐项核对。
- 断点走 gdb 的 `-break-insert 文件:行` / `-break-list` / `-break-delete`，面板从当前光标行下断、列出命中次数并可删除；目标停下时 gdb 的 `*stopped` 会变成 `debug.event` 推给面板，自动重读一次寄存器现场。
- 单步是 `-exec-next` / `-exec-step` / `-exec-finish`（下一步 / 步入 / 跳出），停下同样走 `debug.event`；监视点用 `-break-watch` 的写、读、读写三种形式，表达式原样交给 gdb 求值，本质仍是断点表里 `type="watchpoint"` 的一行，所以删除和命中计数与普通断点共用一套界面。
- RTT（SEGGER Real-Time Transfer）让固件 printf 不占串口：桥用 OpenOCD 的 telnet 控制口（默认 4444）扫描 RAM 里的控制块、执行 `rtt start`，再把 `rtt server start <本地端口> <通道>` 的 TCP 流按行转成 `debug.rtt`。地址、扫描长度、端口、通道与 telnet 端口都在 `embedlens.debug.json` 的 `rtt` 字段里覆盖，默认 `0x20000000 / 0x2000 / 9090 / 0 / 4444`。
- 断点与 RTT 都依赖调试会话已经连上；会话没起来时桥返回 `no-debug`，面板给的是「先启动调试」而不是空列表。
- 桥默认把 `<工作目录>/firmware` 当作项目根目录，可用 `EMBEDLENS_PROJECT_ROOT` 指向别的固件工程。
- 真机自检是一条命令而不是一张清单：`npm run verify:hardware -- --list` 打印回归项与依赖，`-- --port COM4 --firmware build/line_car.bin` 依次检查主控配置、工具链、串口、遥测帧、`parameter.ack`、`parameter.commit`（`--persist`）、烧录、调试（`--debug`）与 RTT（`--rtt`）。每项给 PASS / FAIL / SKIP，SKIP 表示「没有任何证据」，不会被算成通过；没接板子时依赖硬件的项如实标 SKIP，工具缺失按 FAIL 处理。

## 双对话

- 主对话推进项目，旁对话只答疑；两边都经桥转发到 OpenAI 兼容接口，凭据只存在于桥进程环境变量：`EMBEDLENS_LLM_BASE_URL`、`EMBEDLENS_LLM_MODEL`、`EMBEDLENS_LLM_API_KEY`。未配置时界面明确提示，不发假回答。
- 旁对话里涉及设计或开发的结论需要人点「采纳到项目」，才写成一条项目知识条目（`.embedlens/knowledge.json`），不会自动改代码或改装配。
- 采纳过的知识会参与后续推理：桥把它拼进 system 提示（固定的调试助手立场 + 调用方的风格提示 + 最多 10 条、总额 3000 字的新知识），回答气泡上标「引用 N 条项目知识」，让用户看得出这次回答依据了什么；模型调用失败时不谎报引用条数。
- 现场证据与知识分开注入：发送前前端把当前链路、最新遥测、参数、引脚采样和规则诊断压成最多 8 条只读证据（`src/lib/evidence.ts`），桥再按最多 10 条 / 2200 字截断并编号为 E1、E2…，system 提示要求回答先引用编号、证据不足就直说。证据只放实测值，不把推断写成事实；气泡上标「引用 N 条现场证据」，与知识引用分开计数。会话左下角的「附现场证据」可以整体关掉，避免在无关闲聊里带上现场。
- 对话可以调用一组只读工具（`bridge/tools.mjs`）：列工程文件、按行读文件、查工具链状态、查 SVD 外设摘要、列串口。工具结果截断到 6000 字符，单轮最多 4 个调用、最多 3 轮，超轮直接中止；端点不支持 function calling 时自动退回普通对话。这里故意没有烧录、暂停、单步等有副作用的工具——那些要先有「用户确认再执行」的流程才开放。气泡上标「只读工具 N 次」，鼠标悬停能看到具体工具名。

