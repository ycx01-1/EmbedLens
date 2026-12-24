# EmbedLens 网页演示版

纯前端静态站，点开即体验，不用装环境、不依赖桌面硬件桥。

- 浏览器内数字样机（复用桌面版 `SimulatorTransport`）以 20 Hz 模拟 STM32 循迹小车遥测
- 界面与桌面版一致：3D 小车、实时示波器、诊断面板、参数下发、故障注入
- 页面顶部与状态栏明确标注「网页演示版 · 模拟数据」
- AI 对话、代码工作台、录制回放、烧录、真实硬件连接需要桌面版，演示版已收起这些入口

## 本地构建与预览

```bash
npm ci
npm run build:web     # 产物在 dist-web/
npm run preview:web   # 本地预览
```

## 部署到 GitHub Pages

仓库已带 `.github/workflows/pages.yml`：推到 `main` 或手动触发即构建 `dist-web/` 并发布。

但注意：**私有仓库的 GitHub Pages 需要付费计划**（GitHub Pro / Team / Enterprise）。
免费账号二选一：

1. **把仓库改公开**（推荐，征集也要交代码仓库）：Settings → General → Danger Zone → Change visibility → Make public；
   然后 Settings → Pages → Build and deployment → Source 选 **GitHub Actions**。
   之后每次推 `main` 自动发布，链接形如 `https://<用户名>.github.io/EmbedLens/`。
2. **仓库保持私有，产物托管别处**：把 `dist-web/` 整个目录传到任意静态托管
   （如 Cloudflare Pages、Netlify、Vercel 的拖拽上传），无需改代码，相对路径已适配子路径。

改公开前请确认仓库里没有密钥、私人信息；AI 凭据只在桥进程环境变量里，不在仓库中。
