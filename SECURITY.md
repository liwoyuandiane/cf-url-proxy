# 安全策略

## 这是开放代理，请务必先读

`cf-url-proxy` 默认不限制上游域名（`ALLOWED_HOSTS` 留空）。任何能访问到你部署地址的人，都可以借你的 Worker 出口 IP 访问任意公网地址。长期公开运行前，至少做一件事：

1. **配置域名白名单**（推荐）：在 Cloudflare 控制台设置运行时变量 `ALLOWED_HOSTS`，例如
   ```
   github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com
   ```
2. **叠加访问控制**：Cloudflare Access、WAF 速率限制（例如每 IP 每分钟 60 次请求），或把 Worker 绑定在仅自己可见的自定义域名后。
3. **不要用 `DEBUG=1` 跑生产**：该开关会把异常堆栈返回给客户端。

## 已实现的安全边界

| 边界 | 实现 |
|---|---|
| SSRF | 拒绝环回、私网、链路本地、CGNAT、云元数据、保留/文档地址段；覆盖 IPv4 十进制/八进制/十六进制变体与 IPv6（ULA、link-local、multicast、IPv4-mapped、IPv4-compatible）；拒绝代理自身域名；非法 IPv6 zone 由 URL 解析层拒绝 |
| 白名单 | `ALLOWED_HOSTS`，支持 `*.example.com` |
| 请求头 | 清理 Cookie、Referer、Origin、Forwarded、Via、`X-Forwarded-*` 及所有 `cf-*` 注入头；强制 `accept-encoding: identity` |
| 响应头 | 剥离上游 `Set-Cookie`、`Clear-Site-Data`、CSP、`X-Frame-Options`；统一加 `X-Robots-Tag: noindex` |
| 重定向 | 3xx `Location` 改写回本站路径；`javascript:`/`data:` 等危险协议直接丢弃 |
| 信息泄露 | 未捕获异常默认只返回通用提示，堆栈仅写入 Worker 日志；`DEBUG=1` 才回显 |
| 首页 | `noopener,noreferrer` + 禁用 Referer + 拒绝非 http(s) 协议输入 |

## 已知限制（不在代码层能解决）

- **DNS rebinding**：Worker 无法在 `fetch()` 前解析目标域名。若需要强边界，请用 `ALLOWED_HOSTS` 精确枚举域名，而不是依赖 `isPrivate()` 的字面检查。
- **非标端口 / 橙云目标**：Cloudflare 对启用 CDN 代理的目标仅支持有限端口；裸 IP 目标受 Cloudflare `fetch()` 限制。
- **需要登录态的站点**：请求 Cookie 与上游 `Set-Cookie` 均被清理，本代理不维护上游会话。
- **HTML 正文**：本代理是流式透传，不改写 HTML 里的绝对 URL；代理整站浏览不在项目定位内。

## 报告漏洞

请不要在公开 Issue 里贴可被直接利用的攻击细节。请通过仓库的私有漏洞报告入口（Security → Report a vulnerability）或私信维护者提交，附上复现步骤、影响范围与建议修复。确认后会在修复版本发布时致谢。

## 滥用与免责

本仓库仅提供代码。部署者需自行承担其对外提供代理服务所产生的全部责任，并遵守所在司法辖区法律及 Cloudflare 服务条款。作者不对任何滥用行为负责。
