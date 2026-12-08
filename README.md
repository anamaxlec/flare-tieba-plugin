# 贴吧 Flare 插件

给 [Flare](https://github.com/flaresocialapp/Flare) 1.8.1+ 用的百度贴吧只读适配器，基于 Host Plugin API v2（`flare-plugin-sdk@0.1.0-beta.13`）。

> **安全说明**：本插件为**严格只读**版本，不包含点赞、关注、回帖、发帖等任何向百度贴吧写入状态的操作，以降低非官方接口触发账号风控或封禁的风险。

## 功能

| Flare 能力 | 实现 |
| --- | --- |
| 单站一键选择 + 独立游客模式 | `recommendedOrigins` + `allowCustomOrigin: false` + `guest.origin`，安装即可以游客身份逛热榜/推荐/搜吧，添加账号也无需手输域名 |
| `timeline-page` | 搜索命中的贴吧（精确匹配与热门相似吧）可直接在 Flare 内打开临时吧内帖子列表，无需跳出浏览器 |
| `session-challenge` | 已登录账号触发百度安全验证（403 或「百度安全验证」拦截页）时，直接弹出内置 WebView 过验证并自动恢复会话 |
| `settings` + `storage` | 原生离线设置页（更多 → 设置）：广告/推广过滤、关键词屏蔽、默认正序/倒序、相册原图开关、楼中楼预览开关 |
| `timeline` | 贴吧热榜、推荐帖子、吧内帖子列表 |
| `tab-catalog` | 我关注的吧、推荐吧 |
| `post`（`contextTabs` / `contextPage`） | 原生阅读帖子、楼层与楼中楼，支持全部回复 / 只看楼主与正序 / 倒序切换；优先使用 Flare 原生 `flare.html` 解析；支持贴吧表情图片与短代码、昵称表情（`nicknameEmoji`）及代码块、有序列表、引用、表格、上下标与分割线排版 |
| `search` | 搜帖子、搜吧友与搜吧（点击吧卡片站内直开），以及发现页热词 |
| `profile` | 查看吧友资料（头像、昵称、简介与粉丝数） |
| Deep Links | 识别 `tieba.baidu.com/p/<tid>` 并在 Flare 内打开帖子 |

公开内容可以直接以游客身份阅读。登录时，Flare 在内置浏览器打开百度账号页收集会话 Cookie 并记录真实 WebView `User-Agent`，运行期间自动同步服务端刷新的 Cookie。

## 安装

### 从 GitHub 安装（Flare 1.8.1+）

在 Flare 的插件管理里填入本仓库地址并点击 **Install**，确认权限后即可直接以游客身份浏览，或在添加账号页点选「贴吧」走浏览器登录解锁「我关注的吧」。

- 仍停留在 **Flare 1.8.0** 的已安装用户：检查更新时会自动保留现有 v1 插件不受影响；升级到 1.8.1+ 后原地更新即可无缝保留已登录账号。
- 仍停留在 **Flare 1.8.0** 的新安装用户：请从 GitHub Releases 下载最后一个 v1 归档 `.fpp` 手动导入。

插件需要 `mediaNetwork` 权限，用于加载贴吧头像和帖子图片（`himg.bdimg.com`、`imgsrc.baidu.com`、`tiebapic.baidu.com` 等 CDN）。

### 本地开发

Flare Desktop：设置 → 插件 → 右上角菜单 → **Plugin development**，选择本目录（含 `manifest.json`、`plugin.js`、`assets/`、`locales/`、`settings/`）。

```sh
npm install
npm run dev      # 监听 src/plugin.ts，重建根目录 plugin.js
npm run check    # TypeScript 类型检查
npm run build    # 类型检查 + 构建
npm test         # 运行测试
npm run package  # 生成 plugin.fpp
```
