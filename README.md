# cf-url-proxy

[![代码校验](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/ci.yml)
[![部署](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/deploy.yml/badge.svg)](https://github.com/liwoyuandiane/cf-url-proxy/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## About / 项目介绍

`cf-url-proxy` 是部署在 Cloudflare 边缘的**通用 URL 前缀反向代理**：把目标链接接在本站路径后面即可回源，不存文件、不建数据库、不需要服务器。

```
https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
                 └──────── 上游域名 ────────┘└──── 上游路径 ────┘
```

仓库根目录即项目目录（GitHub 仓库名固定为 `cf-url-proxy`）。源码只有两份：`src/worker.js`（代理逻辑）与 `index.html`（首页）；`scripts/build.mjs` 把首页注入逻辑，生成根目录 `_worker.js` —— 这一份产物同时用于 **Cloudflare Workers**、**Cloudflare Pages**（Advanced mode 入口）与 Dashboard 直接粘贴。产物已入库，CI 强制校验与源码同步，不存在两套代码各改各的。

首页是极简深色输入框（`#121212` 背景、526×54px 直角框、距顶 14vh）：粘贴链接后按**回车**或点右侧 **→**，直接在新窗口打开代理地址，当前页保持不动。页面底部固定居中预留**备案信息展示位**（由 `ICP_BEIAN` 填写，默认不显示）与**版本号**（默认 `v2.0.0`，可由 `APP_VERSION` 覆盖）。

> 与同类项目的定位差异、以及本仓库相对它们的取舍，见 [同类项目对比](#同类项目对比)。安全边界与已知限制见 [安全提示](#安全提示)。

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
| 可配置 | `HOME_TITLE`（首页标题）、`ALLOWED_HOSTS`（默认 GitHub 系 5 项白名单；**单独填 `all` 才允许所有主机，留空只回落默认值**）、`ICP_BEIAN` / `ICP_BEIAN_URL`（底部备案位）、`APP_VERSION`（底部版本号）、`CORS`、`DEBUG`；文本类变量均做 HTML 转义 |
| 兜底 | 最外层异常转成可读文本且不泄露堆栈（避免 Error 1101 白屏）；`favicon.ico` / `robots.txt` 不被误当上游域名 |
| 自检 | **71 项** mock `fetch` 断言，含首页内联脚本真实执行、备案/版本号注入与版本号三处一致性校验，不需要 Cloudflare 账号或网络 |

## 用法

首页粘贴链接后回车，或直接访问：

```
https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
https://你的域名/github.com/owner/repo/archive/refs/heads/main.zip
https://你的域名/https://codeload.github.com/owner/repo/zip/refs/heads/main
```

命令行：

```bash
curl -L -O https://你的域名/raw.githubusercontent.com/user/repo/main/index.json
curl -L -C - -O https://你的域名/github.com/owner/repo/releases/download/v1/app.zip
```

首页只接受 http/https 完整链接或裸域名；`ftp://`、`javascript:`、`data:` 等输入不会跳转，也不会被静默改成 https 域名。

> **默认只代理 GitHub 系域名**。要代理其他域名，需按「Cloudflare 运行时变量」章节配置白名单；要允许所有主机，把 `ALLOWED_HOSTS` 明确设为 `all`（**不要把变量留空**，留空只回落到默认白名单）。白名单外的请求返回 `403 域名不在白名单`。

## 部署

### A. GitHub Actions 自动部署（本仓库主要方式）

在 GitHub 仓库配置好下列变量/密钥后，**每次 push 到 `main` 默认只部署 Cloudflare Pages**；需要改为部署 Workers 时，把仓库变量 `DEPLOY_TARGET` 设为 `workers`（见下文「部署目标」）。两种目标互斥，一次运行只执行一条部署命令，不会同时部署两者。无需本地执行命令。

#### 1. 一次性前置准备

1. **创建 API Token**：Cloudflare Dashboard → My Profile → API Tokens → Create Token → **Create Custom Token**，Account 范围至少勾选 `Cloudflare Pages: Edit`（对应默认的 Pages 部署）；若会通过 `DEPLOY_TARGET=workers` 部署 Workers，还需 `Workers Scripts: Edit`。建议同时给 `Account Settings: Read`，便于 wrangler 探测账号。Account Resources 选 `Include → 只选要部署的那个账号`，不需要 Zone / DNS 权限。官方模板 **Edit Cloudflare Workers** 不含 `Cloudflare Pages: Edit`，直接套用会让默认的 Pages 部署失败。首次创建 Worker 可能需要 product-level **Admin** 权限。Token 只显示一次，立即复制。
2. **取 Account ID**：Workers & Pages → Overview 页面右侧。
3. **在 GitHub 配置**：仓库 → Settings → Secrets and variables → Actions，按下表添加。
4. **预建 Pages 项目**（仅默认 Pages 目标需要，首次二选一）：在 Cloudflare 控制台创建名为 `cf-url-proxy` 的 Pages 项目，或本地执行 `npx wrangler pages project create cf-url-proxy --production-branch=main`。切到 Workers 目标时不需要 Pages 项目。
5. **不要同时启用 Cloudflare 自带的 Git 集成**：本项目由 Actions 负责部署，双重部署会互相覆盖。

#### 2. GitHub 变量 / 密钥清单

| 位置 | 名称 | 必需 | 说明 |
|---|---|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` | 是 | 上一步创建的 API Token，仅存于 GitHub Secrets，代码与配置文件中不出现 |
| Secrets | `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare Account ID |
| Variables | `CLOUDFLARE_PAGES_PROJECT` | 否 | Pages 项目名，默认 `cf-url-proxy`；留空即使用默认值 |
| Variables | `DEPLOY_TARGET` | 否 | 部署目标：不设置 = 只部署 Pages（默认）；设为 `workers` = 只部署 Workers |

> 这两类 Secret 是**部署凭证**，与下面「Cloudflare 运行时变量」是两回事，不要混填。

#### 3. 部署目标：默认 Pages，可切 Workers

一次运行**只执行一条部署命令**，不会同时部署 Workers 与 Pages。目标按以下优先级解析：

| 优先级 | 来源 | 取值 | 结果 |
|---|---|---|---|
| 1 | 手动 Run workflow 的 `target` 下拉 | `pages` / `workers` | 临时覆盖，只影响本次运行 |
| 2 | 仓库 Variable `DEPLOY_TARGET` | `workers` / `pages` / 未设置 | `workers` → 只部署 Workers；`pages` 或未设置 → 只部署 Pages |
| 3 | 兜底默认值 | — | 只部署 Pages |

- `push` 到 `main` 时没有手动输入，直接读 `DEPLOY_TARGET`；**不配置该变量即默认只部署 Pages**。
- 手动运行时下拉默认是 `跟随仓库变量`（沿用变量配置）；显式选 `pages` / `workers` 则临时覆盖。
- 变量填了 `pages` / `workers` 之外的值，「校验部署目标」步骤会直接报错，不会静默跳过部署。
- 切换目标后，另一端已部署的资源不会被删除，但会停止更新（例如改为 Workers 后，Pages 版本停留在切换前的 commit）。

#### 4. 触发与流程

- `push` 到 `main`：`verify`（**先校验入库产物同步** → 生成 `dist/` → 4 个 JS 语法检查 → 71 项自检）通过后，单个 `deploy` job 按部署目标执行**一条**命令：Pages 用 `wrangler pages deploy dist`（默认），Workers 用 `wrangler deploy`。
- 在 Actions 页手动 **Run workflow**（`workflow_dispatch`）可随时补一次部署，并用 `target` 下拉临时指定本次目标。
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
| `.github/workflows/ci.yml` | PR、push 到非 main 分支、手动 | 只校验：同步校验 → build → 语法 → 71 项自检，不部署 |
| `.github/workflows/deploy.yml` | push 到 `main`、手动 | `verify` 通过后按部署目标只执行一条部署命令（默认 Pages，可切 Workers） |
| `.github/dependabot.yml` | 每月 | 自动跟踪并更新 Actions 版本（本项目零运行时依赖） |

使用 `actions/checkout@v7`、`actions/setup-node@v6`、`cloudflare/wrangler-action@v4`。Pages 部署目录 `dist/` 由 `scripts/build.mjs` 生成，只含 `_worker.js` + `index.html`，已加入 `.gitignore`，不入库。部署目标由 `env.TARGET` 单一值决定，`command` 二选一，因此不存在两条部署命令并发的可能。

> **为什么 CI 先 `--check` 再 `build`**：如果顺序反过来，`build` 会用源码覆盖已提交的 `_worker.js`，同步校验就永远通过，等于形同虚设。先校验才能真正拦住「改了源码忘重新生成产物」的提交；CI 还会用 `git diff --exit-code -- _worker.js` 再确认一次构建没有改动入库产物。

## 项目结构

| 文件 | 角色 |
|---|---|
| `index.html` | 首页唯一源（含交互脚本、底部备案位与版本号） |
| `src/worker.js` | 逻辑唯一源，`"__HOME_HTML__"` 是注入占位；`DEFAULT_ALLOWED_HOSTS` 是默认白名单，`ALLOW_ALL_HOSTS` 是「允许所有」的唯一取值，`DEFAULT_APP_VERSION` 是仓库版本号 |
| `scripts/build.mjs` | 注入首页 → `_worker.js` + `dist/`；`--check` 只校验同步 |
| `scripts/test.mjs` | 71 项自检，mock `fetch`，含首页内联脚本真实执行、`ALLOWED_HOSTS` 语义校验与版本号三处一致性校验 |
| `_worker.js` | **生成物，已入库**：三种部署共用 |
| `wrangler.toml` | Wrangler 部署配置（name / main / compatibility_date） |
| `.assetsignore` | Pages 静态资源排除表，仅备用部署路径（以仓库根为输出目录）需要；主路径 `pages deploy dist` 用不到 |
| `.gitignore` | 排除 `node_modules/`、`dist/`、`.wrangler/`、`.workbuddy/`、`.env*` 等 |
| `.gitattributes` | 强制文本文件入库/检出均为 LF；`_worker.js` 是逐字节校验的入库产物，CRLF 会误报不同步 |
| `.github/workflows/` | CI 与自动部署工作流 |
| `LICENSE` / `README.md` | MIT 协议与本文档 |

## Cloudflare 运行时变量（可选，非部署凭证）

在 **Worker → Settings → Variables** 或 **Pages → Settings → Environment variables** 里配置；Worker 也可写进 `wrangler.toml` 的 `[vars]`（当前全部注释）。所有变量不设置即按默认行为运行。

> **注意：改完变量必须重新部署，否则不生效**（最常见的「明明加了 `ALLOWED_HOSTS`，访问还是 `403 域名不在白名单`」的原因）。
>
> Pages / Workers 的运行时变量是**按部署快照绑定**的：在控制台新增或修改变量只影响之后的部署，正在线上运行的那次部署仍使用修改之前的配置 —— 也就是 `ALLOWED_HOSTS` 未设置，回落到默认 GitHub 白名单。重新部署二选一：
>
> 1. **最快**：Cloudflare Dashboard → Workers & Pages → 项目 → **Deployments** → 最新一条生产部署右侧 `⋯` → **Retry deployment**（不改代码、不用 git 推送）。
> 2. GitHub → Actions → **部署到 Cloudflare** → **Run workflow**（`target` 选 `pages`），或 push 一次 `main`，让 Actions 重新部署。
>
> 另外确认变量填在「**生产**」标签页：`xxx.pages.dev` 主域名用的是生产环境变量，「预览基础」只作用于分支预览部署。GitHub 仓库的 Variables / Secrets 是部署凭证，把 `ALLOWED_HOSTS` 填到 GitHub **不会**注入运行时。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOME_TITLE` | `index.html` 内的 `<title>`（文件下载服务） | 首页标题，对 `& < > " '` 做 HTML 转义；设置后优先用内嵌首页 |
| `ALLOWED_HOSTS` | `github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com` | 逗号分隔白名单，支持 `*.example.com`；**未设置 / 留空都用此默认值；只有单独填 `all` 才允许所有主机**（见下节） |
| `ICP_BEIAN` | 空（不显示） | 页面底部居中显示的备案信息文本，如 `粤ICP备12345678号`；做 HTML 转义 |
| `ICP_BEIAN_URL` | `https://beian.miit.gov.cn/` | 备案信息的链接；仅 `http`/`https` 生效，其它协议或非法 URL 一律回落默认值 |
| `APP_VERSION` | `DEFAULT_APP_VERSION`（仓库版本号，当前 `2.0.0`） | 页面底部显示的版本号；仅影响展示，不替代仓库版本号（见「版本号规则」） |
| `CORS` | 自动加 CORS 响应头 | 填 `0` 关闭自动 `Access-Control-Allow-Origin` 与 `Access-Control-Expose-Headers` |
| `DEBUG` | 关闭 | 填 `1` 时把未捕获异常堆栈返回给客户端，仅用于线上排错，生产勿开 |

### ALLOWED_HOSTS：默认值 / `all` / 自定义规则

**默认行为（未设置或留空）**：只放行 5 项规则覆盖的主机 —— `github.com`、`codeload.github.com`，以及 `*.githubusercontent.com` 下的任意子域（`raw.`、`gist.`、`objects.`、`avatars.` 等）。匹配是**精确主机名**或**通配子域**，不做前缀模糊匹配：`api.github.com`、`github.com.evil.com` 都不在默认白名单内，返回 `403 域名不在白名单`。

**`all` = 允许所有主机**：本版本起「允许所有」只能用这一个明确的取值表示 —— `ALLOWED_HOSTS = "all"`（大小写不敏感，允许首尾空格）。**留空不再有此含义**：空字符串、纯空白、全空逗号串、`"[]"`、空数组、`undefined` / `null` 一律回落到默认 GitHub 白名单。这样控制台里一个「值为空」的变量不会意外把服务变成开放代理。

| 写法 | 效果 |
|---|---|
| 不配置 / `""` / `"   "` / `","` / `"[]"` / `[]` | 默认 GitHub 系 5 项白名单 |
| `"all"` / `"ALL"` / `" all "` | 允许所有主机（开放代理，谨慎） |
| `"google.com"` | 只放行 `google.com` |
| `"*.google.com"` | 放行 `google.com` 及其所有子域 |
| `"github.com,...,cdn.jsdelivr.net"` | 自定义白名单（整体替换默认值，需把要保留的规则一并写全） |

> `all` 必须**单独作为整个值**；`github.com,all`、`all,github.com` 这类混写不会开放代理，`all` 只被当成普通规则。值里不要带引号，也不要写成 `ALLOWED_HOSTS=all` 这样的键值对。

#### 为什么选 `all` 而不是 `*`

| 维度 | `all` | `*` |
|---|---|---|
| 语义清晰度 | 明确的英文单词「全部」，与「关闭白名单」的动作一一对应，不会被误读成一条匹配规则 | 与本项目的 `*.example.com` 通配子域语法撞车：`*` 看起来像「匹配任意主机的通配规则」，而实际想表达的是「关闭白名单」，两种语义挤在一个符号里 |
| 兼容性 | 普通字符串，在 Cloudflare 控制台、GitHub Variables、TOML、YAML、`.env`、shell 里都无需转义或额外引号 | YAML 中 `*` 开头是别名引用（必须加引号）、TOML 必须加引号、shell 里容易被 glob 展开；`ALLOWED_HOSTS: *` 这类写法直接解析失败 |
| 安全性 | 必须显式写出 `all` 才会开放；空值、漏填、控制台隐藏值都不会意外放开 | 「星号 = 放开一切」是很多系统里的危险默认值；误写 `*` 或把它混进规则串时，很难从配置值本身判断服务是否已开放 |

**结论：采用 `all`**。它是无歧义的显式开关，跨平台零转义，并把「意外变开放代理」的风险降到最低。`*` 在本项目中**不被识别为允许所有** —— 写成 `ALLOWED_HOSTS = "*"` 会被当作一条普通规则，任何真实域名都匹配不上，请求返回 403；请统一使用 `all`。

**示例**（写在 `wrangler.toml` 的 `[vars]` 下，或在控制台 Variables 里填值）：

```toml
# 1) 不写这一行 —— 使用默认 GitHub 系白名单（推荐）
#    留空（""）同样回落默认值，不会变成允许所有

# 2) 追加自己的域名（整体替换默认值，需要把原有项一起写上）
ALLOWED_HOSTS = "github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com,cdn.jsdelivr.net"

# 3) 明确允许所有主机（开放代理，谨慎）
ALLOWED_HOSTS = "all"

# 4) 底部备案位与版本号
ICP_BEIAN = "粤ICP备12345678号"
ICP_BEIAN_URL = "https://beian.miit.gov.cn/"
APP_VERSION = "2.0.0"
```

**白名单对整条下载链路生效**：上游 302 的 `Location` 会被改写成本站路径，浏览器发起的下一跳请求仍要过白名单。默认白名单已包含 `objects.githubusercontent.com`、`codeload.github.com` 等 GitHub 下载重定向目标；若上游跳到白名单外的 CDN，需把该域名一并列入，否则下一跳返回 403。设为 `all` 时整条链路都不再受白名单限制。

### 首页底部备案位与版本号

首页底部固定居中显示两样内容：备案信息（`ICP_BEIAN`，默认隐藏）与版本号（默认取 `DEFAULT_APP_VERSION`，当前 `v2.0.0`）。两者都来自运行时变量，文本与链接均做 HTML 转义，链接只放行 `http`/`https`；配置后必须重新部署才会生效。未配置任何首页变量时，Worker 返回的首页与 `index.html` 逐字节一致，Pages 的 `env.ASSETS` 静态首页也保持同样效果。

## 本地开发

**零第三方依赖，不需要 `npm install`**（Node ≥ 18，本机实测 v22.x）。

```bash
npm run build     # 改了 src/worker.js 或 index.html 后必须重新生成 _worker.js + dist/
npm run check     # 校验生成物与源码是否同步
npm test          # 71 项自检
npm run verify    # check + test，提交前跑一次
```

改了源码却忘记 `npm run build` 就提交，CI 的「校验生成物与源码同步」会失败。

## 版本号规则（每次更新必做）

版本号以 `package.json` 的 `version` 为唯一来源，当前为 **`2.0.0`**。**后续每一次更新（代码、配置、示例、文档、工作流）都必须同步递增版本号**，并同时更新以下三处，缺一不可：

| # | 位置 | 内容 |
|---|---|---|
| 1 | `package.json` | `"version": "X.Y.Z"` |
| 2 | `src/worker.js` | `DEFAULT_APP_VERSION = 'X.Y.Z'` |
| 3 | `index.html` | 底部 `<span class="version" id="version">vX.Y.Z</span>` |

改完运行 `npm run build` 重新生成 `_worker.js` 与 `dist/`，再执行 `npm run verify`。自检会强制校验三处版本号一致，不一致直接失败；CI 的 `--check` 会拦截未重新构建的产物。运行时变量 `APP_VERSION` 只是**临时覆盖页面展示**，不能替代仓库版本号的同步更新。

递增建议：修复问题 → 修订号 `X.Y.(Z+1)`；新增功能 / 配置项 → 次版本号 `X.(Y+1).0`；破坏性变更（如本次「留空不再等于允许所有」）→ 主版本号 `(X+1).0.0`。本次因 `ALLOWED_HOSTS` 空值语义不兼容，由 `1.1.0` 升至 `2.0.0`。

## 安全提示

- **默认不是开放代理**：`ALLOWED_HOSTS` 未设置或留空时都只放行 GitHub 系 5 项规则覆盖的主机。只有**明确设为 `all`** 才回到任意公网域名均可代理的状态 —— 长期公开运行时请保留默认白名单，或叠加 Cloudflare Access / WAF 速率限制。
- `isPrivate()` 做的是字面 IP / 域名匹配，已覆盖 IPv4 全部保留段与 IPv6 ULA / link-local / multicast / IPv4-mapped，`new URL()` 会先规范化十进制、八进制、十六进制 IP 变体。**无法防御 DNS rebinding** —— 精确白名单才是可靠边界。
- 请求头里的 Cookie、Referer、Origin、CF 注入头、`X-Forwarded-*` 会被删除，但上游仍会看到 Cloudflare 出口 IP —— 这是边缘代理的预期行为。
- 不代理需要登录态的站点（上游 `Set-Cookie` 被剥离）；`/robots.txt` 固定返回 `Disallow: /`，所有响应带 `X-Robots-Tag: noindex`。
- 不要用 `DEBUG=1` 跑生产：该开关会把异常堆栈返回给客户端。
- API Token 等凭证只从 GitHub Secrets / 环境变量读取，仓库中任何文件都不得出现明文凭证。

### 已实现的安全边界

| 边界 | 实现 |
|---|---|
| SSRF | 拒绝环回、私网、链路本地、CGNAT、云元数据、保留/文档地址段；覆盖 IPv4 十进制/八进制/十六进制变体与 IPv6（ULA、link-local、multicast、IPv4-mapped、IPv4-compatible）；拒绝代理自身域名；非法 IPv6 zone 由 URL 解析层拒绝 |
| 白名单 | `ALLOWED_HOSTS`，默认 GitHub 系 5 项，支持 `*.example.com`；留空回落默认值，只有单独填 `all` 才允许所有主机 |
| 请求头 | 清理 Cookie、Referer、Origin、Forwarded、Via、`X-Forwarded-*` 及所有 `cf-*` 注入头；强制 `accept-encoding: identity` |
| 响应头 | 剥离上游 `Set-Cookie`、`Clear-Site-Data`、CSP、`X-Frame-Options`；统一加 `X-Robots-Tag: noindex` |
| 重定向 | 3xx `Location` 改写回本站路径；`javascript:`/`data:` 等危险协议直接丢弃 |
| 信息泄露 | 未捕获异常默认只返回通用提示，堆栈仅写入 Worker 日志；`DEBUG=1` 才回显 |
| 首页 | `noopener,noreferrer` + 禁用 Referer + 拒绝非 http(s) 协议输入 |

### 已知限制（不在代码层能解决）

- **DNS rebinding**：Worker 无法在 `fetch()` 前解析目标域名。若需要强边界，请用 `ALLOWED_HOSTS` 精确枚举域名，而不是依赖 `isPrivate()` 的字面检查。
- **非标端口 / 橙云目标**：Cloudflare 对启用 CDN 代理的目标仅支持有限端口；裸 IP 目标受 Cloudflare `fetch()` 限制。
- **需要登录态的站点**：请求 Cookie 与上游 `Set-Cookie` 均被清理，本代理不维护上游会话。
- **HTML 正文**：本代理是流式透传，不改写 HTML 里的绝对 URL；代理整站浏览不在项目定位内。

### 报告漏洞与免责

请不要在公开 Issue 里贴可被直接利用的攻击细节。请通过仓库的私有漏洞报告入口（Security → Report a vulnerability）或私信维护者提交，附上复现步骤、影响范围与建议修复。

本仓库仅提供代码。部署者需自行承担其对外提供代理服务所产生的全部责任，并遵守所在司法辖区法律及 Cloudflare 服务条款。作者不对任何滥用行为负责。

## 同类项目对比

调研并核对了以下 GitHub 仓库（2026-12）：

| 项目 | 协议 | 关键做法 | 本项目取舍 |
|---|---|---|---|
| `hunshcn/gh-proxy` | — | Service Worker 语法、`?q=` 301、GitHub 域名正则白名单、剥离 `Clear-Site-Data`/CSP、`Access-Control-Expose-Headers: *` | 借鉴响应头处理与 GitHub 域名白名单思路；改为 ESM + 任意域名首段寻址，白名单由 `ALLOWED_HOSTS` 配置（默认 GitHub 系，可改 / 可明确设为 `all`） |
| `jonssonyan/cf-workers-proxy` | GPL-3.0 | 根目录 `_worker.js`、Fork + 连 Git 部署、UA/IP/地区黑白名单正则、`URL302`、`KEEP_PATH`、`DEBUG` | 借鉴根目录 `_worker.js` 布局与 `DEBUG`；不用正则过滤链（复杂且易误配），改用 `ALLOWED_HOSTS` |
| `LeeonFun/CF-Worker-Proxy` | MIT | 三种寻址、HMAC 登录、HTML 改写、Set-Cookie 改写、Cache API + `x-proxy-cache`、IPv6 SSRF 段、`x-robots-tag: noindex`、`accept-encoding: identity` | 借鉴 IPv6 SSRF 覆盖、压缩头处理、noindex、调试开关；不做 HTML 改写/缓存/鉴权（超出「下载代理」定位，且会破坏流式透传） |
| `QImageLab/cfproxy` | — | Fork 零配置、`/proxyport/` 自定义端口、DEPLOY.md + FAQ.md | 本项目首段寻址天然支持 `host:port`，无需额外路由；文档合并进单 README |
| `ivesyi/cf-worker-proxy` / `gaboolic/cloudflare-reverse-fast` | — | `/proxy/` 前缀、极简单文件、参考 `cloudflare-reverse-proxy` | 首段寻址更短，无需固定前缀 |
| `hoochon/openweb` | MIT | 密码保护、双语导航、热门站点入口 | 密码保护与站点导航超出本项目定位；改用 CF Access 作为可选加固 |
| `AlexeiLeery/web-proxy` | — | 智能重试、HTML/CSS/M3U8 链接重写、差异化缓存、媒体优化 | 内容改写会破坏下载流式透传，不采纳 |
| `yebin-xu/flareprox` | MIT | Python 脚本批量创建 Worker、query/header 两种目标传参、IP 轮换 | 面向不同场景，仅记录 |

**本项目相对同类的主要优势**：单一逻辑源 + 一份生成物通吃三种部署、零第三方依赖、71 项可离线运行的自检（含首页交互真实执行）、CI 强制校验产物同步、默认 Pages 单线自动部署且可一键切换 Workers。

**主要差异**：同类项目多为「粘贴即用」的单文件或 Service Worker 语法；本项目坚持 ESM + 构建注入 + 产物入库，换来的是可测试的工程化结构。

## 变更记录

相对初始版本的改动，详见提交历史：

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
| 11 | P2 | 新增 `.github/dependabot.yml`；两 workflow 加 `concurrency` / `timeout-minutes`，修掉重复 build |
| 12 | P2 | `.assetsignore` 注释澄清作用范围；README 补同类项目对比、优化记录、DEBUG 说明，自检基线 31 → 40 |
| 13 | P1 | 新增 `.gitattributes` 锁定 LF：Windows 全局 `core.autocrlf=true` 会在检出时把 `_worker.js` 转成 CRLF，令 `build.mjs --check` 的逐字节比对与 CI 的 `git diff --exit-code` 误报产物不同步 |
| 14 | P0 | `ALLOWED_HOSTS` 改为默认 GitHub 系 5 项白名单 + 三态解析（未设置 / 显式留空 / 自定义；**该留空语义已于 #17 调整，留空现回落默认白名单**）；`SECURITY.md` 内容并入 README 后删除；自检 40 → 47 |
| 15 | P2 | 深度优化（零外部行为变更）：正则 / 查表 / 小数组提为模块级常量，消除 `isPrivate()` 8 处冗余 `endsWith`，CORS 方法串由 `PROXY_METHODS` 派生；`build.mjs` 改函数式 replacement 消除 `$&` 特殊序列隐患并用 `Error.cause` 保留原始堆栈；自检 47 → 58 项；修正 README 的 API Token 权限说明 |
| 16 | P1 | 部署改为单一目标：默认只部署 Pages，通过 `DEPLOY_TARGET` 变量或手动 `target` 下拉切换为 Workers；两个部署 job 合并为一个、`command` 二选一，杜绝同时部署两者；README 同步部署行为说明 |
| 17 | P0 | `ALLOWED_HOSTS` 空值语义收敛：留空（空串 / 空白 / `[]` / 空数组）一律回落默认 GitHub 白名单，不再表示允许所有；新增唯一明确取值 `all`（对比 `*` 后选定：语义无歧义、跨平台零转义、避免误配成开放代理），`*` 与 `github.com,all` 之类混写均按普通规则处理；README / `wrangler.toml` / 代码注释 / 示例全量同步 |
| 18 | P1 | 首页底部固定居中新增备案信息展示位（`ICP_BEIAN` + `ICP_BEIAN_URL`，文本与链接均转义、链接仅放行 http/https）与版本号展示位（`APP_VERSION`）；新增版本号变量与「每次更新同步递增」规则，版本号 `1.1.0 → 2.0.0`，自检 58 → 71 项（含三处版本号一致性校验、`HOME_TITLE` 的 `$&` 边界修复） |

## 仓库

- 地址：<https://github.com/liwoyuandiane/cf-url-proxy>
- 克隆与后续同步：

```bash
git add .
git commit -m "your message"
git push origin main
```

`git add .` 会带上 `.assetsignore`、`.gitignore`、`.github/workflows/*.yml` 等隐藏/嵌套文件；`dist/`、`.workbuddy/`、`.env*` 已被 `.gitignore` 排除，不会误传。推送到 `main` 后 Actions 默认只部署 Pages（设 `DEPLOY_TARGET=workers` 则只部署 Workers）。

## 协议

[MIT](LICENSE)
