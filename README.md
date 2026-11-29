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

## 署名与许可

- 作者：zyj666888666 — https://github.com/zyj666888666
- 许可：本项目（代码、文档及随项目分发的素材）采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)（署名—非商业性使用—相同方式共享），全文见 [LICENSE](LICENSE)
- 皮肤立绘：原角色「上善无形」（DeepSeek 鲸鱼娘「溟月」），角色设计 ZipZipPipe（B 站），Q 版立绘素材来自 [CrossPet](https://github.com/lokicorvus/crosspet)，同样为 CC BY-NC-SA 4.0
- 音效：[Mixkit](https://mixkit.co/free-sound-effects/) 免费音效，适用 Mixkit License
- 完整素材署名见 [CREDITS.txt](src/renderer/assets/CREDITS.txt)

转载或再创作请保留以上署名，并遵循相同协议，不得用于商业用途。
