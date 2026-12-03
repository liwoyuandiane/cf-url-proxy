# cf-url-proxy

[![CI](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/ci.yml)
[![Deploy](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/deploy.yml/badge.svg)](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## About / 项目介绍

`cf-url-proxy` 是部署在 Cloudflare 边缘的**通用 URL 前缀反向代理**：把目标链接接在本站路径后面即可回源，不存文件、不建数据库、不需要服务器。

```
https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
                 └──────── 上游域名 ────────┘└──── 上游路径 ────┘
```

仓库根目录即项目目录（GitHub 仓库名固定为 `cf-url-proxy`）。源码只有两份：`src/worker.js`（代理逻辑）与 `index.html`（首页）；`scripts/build.mjs` 把首页注入逻辑，生成根目录 `_worker.js` —— 这一份产物同时用于 **Cloudflare Workers**、**Cloudflare Pages**（Advanced mode 入口）与 Dashboard 直接粘贴。产物已入库，CI 强制校验与源码同步，不存在两套代码各改各的。

首页是极简深色输入框（`#121212` 背景、526×54px 直角框、距顶 14vh）：粘贴链接后按**回车**或点右侧 **→**，直接在新窗口打开代理地址；若浏览器拦截弹窗则退回当前页跳转。

> 与同类项目的定位差异、以及本仓库相对它们的取舍，见 [同类项目对比](#同类项目对比)。安全边界与已知限制见 [SECURITY.md](SECURITY.md)。

## 功能说明

| 能力 | 说明 |
|---|---|
| 通用前缀反代 | 路径首段当上游域名，自动补 `https://`；完整 URL 形式 `/https://host/x` 也支持，query 原样透传 |
| 下载链路 | `Range` 等请求头透传（断点续传）；上游 3xx 的 `Location`（含 `//host` 协议相对形式）改写回本站路径，下载不会中途跳出代理 |
| 全方法支持 | GET / HEAD / POST / PUT / PATCH / DELETE，请求体经 `duplex: 'half'` 流式转发 |
| SSRF 防护 | 拒绝环回、私网、链路本地、CGNAT、云元数据、保留/文档地址段；覆盖 IPv4 十进制/八进制/十六进制变体与 IPv6（ULA、link-local、multicast、IPv4-mapped、IPv4-compatible）；拒绝代理自身域名 |
| 请求头清理 | 移除 Cookie、Referer、Origin、Forwarded、Via、`X-Forwarded-*` 及所有 `cf-*` 注入头；强制 `accept-encoding: identity` |
| 响应头处理 | 剥离上游 `Set-Cookie`、`Clear-Site-Data`、CSP、`X-Frame-Options`；危险协议的 `Location` 直接丢弃；压缩声明与长度不一致时自动清理 |
| 响应头增强 | 自动 CORS（含 `Access-Control-Expose-Headers`）、统一 `X-Robots-Tag: noindex, nofollow` |
| 部署适配 | 一份 `_worker.js` 通吃 Workers / Pages / 粘贴；Pages 下优先转发 `env.ASSETS`，拿不到则回退内嵌首页 |
| 可配置 | `HOME_TITLE`（首页标题，做 HTML 转义）、`ALLOWED_HOSTS`、`CORS`、`DEBUG` |
| 兜底 | 最外层异常转成可读文本且不泄露堆栈（避免 Error 1101 白屏）；`favicon.ico` / `robots.txt` 不被误当上游域名 |
| 自检 | **40 项** mock `fetch` 断言，含首页内联脚本真实执行，不需要 Cloudflare 账号或网络 |

## 用法

首页粘贴链接后回车，或直接访问：

```
https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
https://你的域名/github.com/owner/repo/archive/refs/heads/main.zip
https://你的域名/https://example.com/a.zip
```

命令行：

```bash
curl -L -O https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
curl -L -C - -O https://你的域名/github.com/owner/repo/releases/download/v1/app.zip
```

首页只接受 http/https 完整链接或裸域名；`ftp://`、`javascript:`、`data:` 等输入不会跳转，也不会被静默改成 https 域名。

## 部署

### A. GitHub Actions 自动部署（本仓库主要方式）

在 GitHub 仓库配置好下列变量/密钥后，**每次 push 到 `main` 自动同步部署到 Cloudflare Workers 与 Pages**，无需本地执行命令。

#### 1. 一次性前置准备

1. **创建 API Token**：Cloudflare Dashboard → My Profile → API Tokens → Create Token。推荐直接使用官方模板 **Edit Cloudflare Workers**（覆盖 Workers 与 Pages 部署所需权限）。若自定义 Token，Account 范围至少要有 `Cloudflare Pages: Edit` 与 `Workers Scripts: Edit`；注意首次创建 Worker 需要 product-level **Admin** 权限。不需要 Zone / DNS 权限。Token 只显示一次，立即复制。
2. **取 Account ID**：Workers & Pages → Overview 页面右侧。
3. **在 GitHub 配置**：仓库 → Settings → Secrets and variables → Actions，按下表添加。
4. **预建 Pages 项目**（仅首次，二选一）：在 Cloudflare 控制台创建名为 `cf-url-proxy` 的 Pages 项目，或本地执行 `npx wrangler pages project create cf-url-proxy --production-branch=main`。
5. **不要同时启用 Cloudflare 自带的 Git 集成**：本项目由 Actions 负责部署，双重部署会互相覆盖。

#### 2. GitHub 变量 / 密钥清单

| 位置 | 名称 | 必需 | 说明 |
|---|---|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` | 是 | 上一步创建的 API Token，仅存于 GitHub Secrets，代码与配置文件中不出现 |
| Secrets | `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare Account ID |
| Variables | `CLOUDFLARE_PAGES_PROJECT` | 否 | Pages 项目名，默认 `cf-url-proxy`；留空即使用默认值 |

> 这两类 Secret 是**部署凭证**，与下面「Cloudflare 运行时变量」是两回事，不要混填。

#### 3. 触发与流程

- `push` 到 `main`：`verify`（**先校验入库产物同步** → 生成 `dist/` → 4 个 JS 语法检查 → 40 项自检）通过后，**并行**执行 `deploy-worker`（`wrangler deploy`）与 `deploy-pages`（`wrangler pages deploy dist`）。
- 在 Actions 页手动 **Run workflow**（`workflow_dispatch`）可随时补一次部署。
- 任何一步失败都不会部署；缺少 Secret 时部署 job 会明确报错。
- 两个 workflow 都设了 `concurrency`：部署任务按序排队、不被中途取消，避免连续 push 互相覆盖。

### B. 手动 Wrangler

```bash
npx wrangler login
npx wrangler deploy                                                        # Worker：读 wrangler.toml，main = _worker.js
npx wrangler pages deploy dist --project-name=cf-url-proxy --branch=main    # Pages
```

`wrangler.toml` 的 `name` 与 `main` 已配好；要求 Node ≥ 18。仓库无第三方依赖，`npx` 只在显式部署时下载 wrangler。

### C. Pages 拖拽上传 / Worker 编辑器粘贴

- **Worker**：Create Worker → Edit code → 把根目录 `_worker.js` 全文粘进去 → Deploy。纯 Worker 没有 `env.ASSETS`，自动用内嵌首页。
- **Pages 拖拽**：把 `dist/` 目录里的两个文件（`_worker.js`、`index.html`，**不要把 dist 目录本身套一层**）打包后拖进 Drag and drop 上传框；构建命令 / 输出目录全部留空。

## GitHub Actions 工作流

| 文件 | 触发 | 作用 |
|---|---|---|
| `.github/workflows/ci.yml` | PR、push 到非 main 分支、手动 | 只校验：同步校验 → build → 语法 → 40 项自检，不部署 |
| `.github/workflows/deploy.yml` | push 到 `main`、手动 | `verify` 通过后并行部署 Worker 与 Pages |
| `.github/dependabot.yml` | 每月 | 自动跟踪并更新 Actions 版本（本项目零运行时依赖） |

使用 `actions/checkout@v6`、`actions/setup-node@v4`、`cloudflare/wrangler-action@v4`。Pages 部署目录 `dist/` 由 `scripts/build.mjs` 生成，只含 `_worker.js` + `index.html`，已加入 `.gitignore`，不入库。

> **为什么 CI 先 `--check` 再 `build`**：如果顺序反过来，`build` 会用源码覆盖已提交的 `_worker.js`，同步校验就永远通过，等于形同虚设。先校验才能真正拦住「改了源码忘重新生成产物」的提交；CI 还会用 `git diff --exit-code -- _worker.js` 再确认一次构建没有改动入库产物。

## 项目结构

| 文件 | 角色 |
|---|---|
| `index.html` | 首页唯一源（含交互脚本） |
| `src/worker.js` | 逻辑唯一源，`"__HOME_HTML__"` 是注入占位 |
| `scripts/build.mjs` | 注入首页 → `_worker.js` + `dist/`；`--check` 只校验同步 |
| `scripts/test.mjs` | 40 项自检，mock `fetch`，含首页内联脚本真实执行 |
| `_worker.js` | **生成物，已入库**：三种部署共用 |
| `wrangler.toml` | Wrangler 部署配置（name / main / compatibility_date） |
| `.assetsignore` | Pages 静态资源排除表，仅备用部署路径（以仓库根为输出目录）需要；主路径 `pages deploy dist` 用不到 |
| `.gitignore` | 排除 `node_modules/`、`dist/`、`.wrangler/`、`.workbuddy/`、`.env*` 等 |
| `.gitattributes` | 强制文本文件入库/检出均为 LF；`_worker.js` 是逐字节校验的入库产物，CRLF 会误报不同步 |
| `.github/workflows/` | CI 与自动部署工作流 |
| `SECURITY.md` | 安全边界、已知限制、滥用与漏洞披露 |
| `LICENSE` / `README.md` | MIT 协议与本文档 |

## Cloudflare 运行时变量（可选，非部署凭证）

在 **Worker → Settings → Variables** 或 **Pages → Settings → Environment variables** 里配置；Worker 也可写进 `wrangler.toml` 的 `[vars]`（当前全部注释）。全部可选，留空即零配置可跑。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOME_TITLE` | `index.html` 内的 `<title>`（文件下载服务） | 首页标题，对 `& < > " '` 做 HTML 转义；设置后优先用内嵌首页 |
| `ALLOWED_HOSTS` | 空 | 逗号分隔白名单，支持 `*.example.com`；留空 = 不限制（**生产环境强烈建议配置**，见 [SECURITY.md](SECURITY.md)） |
| `CORS` | 自动加 CORS 响应头 | 填 `0` 关闭自动 `Access-Control-Allow-Origin` 与 `Access-Control-Expose-Headers` |
| `DEBUG` | 关闭 | 填 `1` 时把未捕获异常堆栈返回给客户端，仅用于线上排错，生产勿开 |

`ALLOWED_HOSTS` 示例：

```
github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com
```

## 本地开发

**零第三方依赖，不需要 `npm install`**（Node ≥ 18，实测 v22.22.2）。

```bash
npm run build     # 改了 src/worker.js 或 index.html 后必须重新生成 _worker.js + dist/
npm run check     # 校验生成物与源码是否同步
npm test          # 40 项自检
npm run verify    # check + test，提交前跑一次
```

改了源码却忘记 `npm run build` 就提交，CI 的「校验生成物与源码同步」会失败。

## 安全提示

- **默认是开放代理**：`ALLOWED_HOSTS` 留空时任何公网域名都能走，长期公开运行容易被扫描器当免费跳板。生产环境务必配白名单，或叠加 Cloudflare Access / WAF 速率限制。
- `isPrivate()` 做的是字面 IP / 域名匹配，已覆盖 IPv4 全部保留段与 IPv6 ULA / link-local / multicast / IPv4-mapped，`new URL()` 会先规范化十进制、八进制、十六进制 IP 变体。**无法防御 DNS rebinding** —— 精确白名单才是可靠边界，详见 [SECURITY.md](SECURITY.md)。
- 请求头里的 Cookie、Referer、Origin、CF 注入头、`X-Forwarded-*` 会被删除，但上游仍会看到 Cloudflare 出口 IP —— 这是边缘代理的预期行为。
- 不代理需要登录态的站点（上游 `Set-Cookie` 被剥离）；`/robots.txt` 固定返回 `Disallow: /`，所有响应带 `X-Robots-Tag: noindex`。
- API Token 等凭证只从 GitHub Secrets / 环境变量读取，仓库中任何文件都不得出现明文凭证。

## 同类项目对比

调研并核对了以下 GitHub 仓库（2026-12）：

| 项目 | 协议 | 关键做法 | 本项目取舍 |
|---|---|---|---|
| `hunshcn/gh-proxy` | — | Service Worker 语法、`?q=` 301、GitHub 域名正则白名单、剥离 `Clear-Site-Data`/CSP、`Access-Control-Expose-Headers: *` | 借鉴响应头处理；改为 ESM + 任意域名首段寻址，不做 GitHub 专用白名单 |
| `jonssonyan/cf-workers-proxy` | GPL-3.0 | 根目录 `_worker.js`、Fork + 连 Git 部署、UA/IP/地区黑白名单正则、`URL302`、`KEEP_PATH`、`DEBUG` | 借鉴根目录 `_worker.js` 布局与 `DEBUG`；不用正则过滤链（复杂且易误配），改用 `ALLOWED_HOSTS` |
| `LeeonFun/CF-Worker-Proxy` | MIT | 三种寻址、HMAC 登录、HTML 改写、Set-Cookie 改写、Cache API + `x-proxy-cache`、IPv6 SSRF 段、`x-robots-tag: noindex`、`accept-encoding: identity` | 借鉴 IPv6 SSRF 覆盖、压缩头处理、noindex、调试开关；不做 HTML 改写/缓存/鉴权（超出「下载代理」定位，且会破坏流式透传） |
| `QImageLab/cfproxy` | — | Fork 零配置、`/proxyport/` 自定义端口、DEPLOY.md + FAQ.md | 本项目首段寻址天然支持 `host:port`，无需额外路由；文档合并进单 README |
| `ivesyi/cf-worker-proxy` / `gaboolic/cloudflare-reverse-fast` | — | `/proxy/` 前缀、极简单文件、参考 `cloudflare-reverse-proxy` | 首段寻址更短，无需固定前缀 |
| `hoochon/openweb` | MIT | 密码保护、双语导航、热门站点入口 | 密码保护与站点导航超出本项目定位；改用 CF Access 作为可选加固 |
| `AlexeiLeery/web-proxy` | — | 智能重试、HTML/CSS/M3U8 链接重写、差异化缓存、媒体优化 | 内容改写会破坏下载流式透传，不采纳 |
| `yebin-xu/flareprox` | MIT | Python 脚本批量创建 Worker、query/header 两种目标传参、IP 轮换 | 面向不同场景，仅记录 |

**本项目相对同类的主要优势**：单一逻辑源 + 一份生成物通吃三种部署、零第三方依赖、40 项可离线运行的自检（含首页交互真实执行）、CI 强制校验产物同步、Workers 与 Pages 双线自动部署。

**主要差异**：同类项目多为「粘贴即用」的单文件或 Service Worker 语法；本项目坚持 ESM + 构建注入 + 产物入库，换来的是可测试的工程化结构。

## 优化记录（v1.1.0）

相对 v1.0.0 的改动，详见提交历史：

| # | 类别 | 内容 |
|---|---|---|
| 1 | P0 | 修复 CI 同步校验失效：`--check` 移到 `build` 之前，并加 `git diff --exit-code` 二次确认 |
| 2 | P0 | 补全 SSRF 防护：IPv4 全保留段 + IPv6（ULA / link-local / multicast / IPv4-mapped / IPv4-compatible）+ 变体 IP + 元数据主机名；新增 34 个拦截用例 |
| 3 | P0 | 修复 POST/PUT 请求体：`duplex: 'half'`，新增请求体转发断言 |
| 4 | P0 | 修复压缩响应：请求强制 `accept-encoding: identity`，上游仍压缩时清理 `content-encoding` / `content-length` |
| 5 | P1 | 请求头补删 `referer` / `origin` / `forwarded` / `via` 及所有 `cf-*`；响应头补删 `set-cookie` / `clear-site-data` / `content-security-policy-report-only` |
| 6 | P1 | 错误响应默认不泄露堆栈，新增 `DEBUG=1` 排错开关 |
| 7 | P1 | 响应统一加 `x-robots-tag: noindex`、CORS 加 `access-control-expose-headers` |
| 8 | P1 | 危险协议 `Location` 改为丢弃；支持 `//host/path` 协议相对 Location；HEAD 强制空 body |
| 9 | P1 | 首页 `noreferrer` + 禁用 Referer + 非 http(s) 协议输入不跳转（视觉与交互不变） |
| 10 | P2 | `package.json` 补 repository / homepage / bugs / keywords / `verify` 脚本；`.gitignore` 补 `.env*` 与编辑器目录 |
| 11 | P2 | 新增 `SECURITY.md`、`.github/dependabot.yml`；两 workflow 加 `concurrency` / `timeout-minutes`，修掉重复 build |
| 12 | P2 | `.assetsignore` 注释澄清作用范围；README 补同类项目对比、优化记录、DEBUG 说明，自检基线 31 → 40 |
| 13 | P1 | 新增 `.gitattributes` 锁定 LF：Windows 全局 `core.autocrlf=true` 会在检出时把 `_worker.js` 转成 CRLF，令 `build.mjs --check` 的逐字节比对与 CI 的 `git diff --exit-code` 误报产物不同步 |

## 仓库

- 地址：<https://github.com/liwoyuandiane/cf-url-proxy>
- 克隆与后续同步：

```bash
git add .
git commit -m "your message"
git push origin main
```

`git add .` 会带上 `.assetsignore`、`.gitignore`、`.github/workflows/*.yml` 等隐藏/嵌套文件；`dist/`、`.workbuddy/`、`.env*` 已被 `.gitignore` 排除，不会误传。推送到 `main` 后 Actions 自动部署 Workers 与 Pages。

## 协议

[MIT](LICENSE)
