/**
 * 网页演示版开关：构建时 VITE_WEB_DEMO=1 打开（npm run build:web）。
 * 打开后界面明确标注模拟数据，并收起依赖桌面硬件桥的入口
 * （AI 对话、代码工作台、录制、烧录、硬件桥连接），
 * 只保留浏览器内数字样机：3D 视图、示波器、诊断、参数、故障注入。
 */
export const WEB_DEMO = import.meta.env.VITE_WEB_DEMO === '1';
