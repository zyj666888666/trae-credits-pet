# Trae 积分桌宠

一个常驻桌面右下角的小桌宠，实时显示 Trae 账号的积分余额、各批次额度和过期时间。

## 特点

- 五种皮肤：DeepSeek 鲸鱼娘、GPT 龙娘、Claude 大小姐、Gemini 猫娘、Grok 小恶魔
- 气泡常驻头顶，余额、批次、过期提醒一眼看到
- 跟随 Trae 主窗口一起显示 / 收起
- 敲键盘太猛时自动躲到屏幕边上蹲着
- 拖动、贴边、点击穿透（只有立绘本身吃鼠标）

## 运行

需要 Node.js 18 以上。

```bash
npm install
npm start
```

Windows 下也可以直接双击 `启动桌宠.bat`。

## 技术说明

- Electron + 原生 HTML / CSS / JS，不打包
- 积分数据来自本机 Trae 的登录凭证（只读本地文件，不上传）
- 跟随 Trae 窗口用 koffi 调 Windows 接口轮询；万一加载不了 koffi，会自动退回 PowerShell 方案
- 数据层、插件、窗口逻辑分在 `src/core`、`src/plugins`、`src/renderer`

## 隐私

程序只在本地读取 Trae 的登录凭证用于查询积分，不会上传、不会记录任何账号信息。`data/` 目录是本地运行数据，已在 `.gitignore` 中排除。

## 测试

```bash
npm test
```
