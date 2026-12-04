// Cloudflare Workers / Pages · 通用 URL 前缀反向代理
// 单一逻辑源：本文件 + index.html 经 scripts/build.mjs 注入首页后生成根目录 _worker.js。
// 一份生成物同时用于三种部署：Pages Advanced mode 入口 / Worker 编辑器粘贴 / wrangler.toml main。
//
// 环境变量（全部可选）：
//   HOME_TITLE     首页 <title>，默认取 index.html 内的标题
//   ALLOWED_HOSTS  逗号分隔的上游域名白名单，支持 *.example.com；
//                  未设置 / 留空 = 默认 GitHub 系白名单（见 DEFAULT_ALLOWED_HOSTS），
//                  单独填 "all" = 允许所有主机（空值不再有此含义）
//   ICP_BEIAN      页面底部备案信息文本，默认空（不显示）
//   ICP_BEIAN_URL  备案链接，默认 https://beian.miit.gov.cn/（仅 http/https 生效）
//   APP_VERSION    页面底部显示的版本号，默认取 DEFAULT_APP_VERSION
//   CORS           填 "0" 关闭自动添加的 CORS 响应头
//   DEBUG          填 "1" 时把未捕获异常的堆栈返回给客户端（排错用，生产勿开）

const HOME_HTML = "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"robots\" content=\"noindex,nofollow\">\n<meta name=\"referrer\" content=\"no-referrer\">\n<link rel=\"icon\" href=\"data:,\">\n<title>文件下载服务</title>\n<style>\n  :root { color-scheme: dark; }\n  * { box-sizing: border-box; }\n  html, body { margin: 0; height: 100%; }\n  body { background: #121212; display: flex; justify-content: center; align-items: flex-start;\n         padding-top: 14vh; font: 13px/1.5 system-ui, -apple-system, \"Segoe UI\", \"Microsoft YaHei\", sans-serif; }\n  form { display: flex; width: 526px; max-width: 90vw; height: 54px; border: 1px solid #414141; }\n  input { flex: 1; min-width: 0; padding: 0 16px; border: 0; border-right: 1px solid #414141;\n          background: #3b3b3b; color: #e6e6e6; font: inherit; outline: none; }\n  input::placeholder { color: #6f706f; }\n  button { flex: none; width: 64px; border: 0; background: #121212;\n           color: #e6e6e6; font-size: 16px; cursor: pointer; }\n  button:hover { background: #1e1e1e; color: #fff; }\n  .footer { position: fixed; bottom: 14px; left: 0; right: 0; text-align: center;\n            font-size: 12px; color: #6f706f; }\n  .footer a { color: #6f706f; text-decoration: none; }\n  .footer a:hover { color: #e6e6e6; }\n  .footer .sep { margin: 0 8px; }\n</style>\n</head>\n<body>\n<form id=\"f\" autocomplete=\"off\">\n  <input id=\"u\" placeholder=\"请输入下载链接\" aria-label=\"下载链接\" spellcheck=\"false\">\n  <button type=\"submit\" aria-label=\"跳转\">→</button>\n</form>\n<footer class=\"footer\"><span class=\"beian\" id=\"beian\" hidden></span><span class=\"version\" id=\"version\">v2.0.0</span></footer>\n<script>\n  document.getElementById('f').addEventListener('submit', function (e) {\n    e.preventDefault();\n    var v = document.getElementById('u').value.trim();\n    if (!v) return;\n    // 只接受 http/https 完整链接或裸域名；ftp://、javascript: 等一律忽略，\n    // 避免把它们静默当成 https 域名代理出去。\n    var m = /^([a-z][a-z0-9+.-]*):/i.exec(v);\n    if (m && !/^\\d/.test(v.slice(m[0].length))) {\n      var s = m[1].toLowerCase();\n      if (s !== 'http' && s !== 'https') return;\n    }\n    var i = v.indexOf('://');\n    var rest = (i === -1 ? v : v.slice(i + 3)).replace(/^\\/+/, '');\n    if (!rest) return;\n    // noopener 会让 window.open() 恒返回 null，不能用它判断弹窗是否被拦截；\n    // 且交互要求旧窗口保持不动，因此不做 location.href 兜底。\n    window.open('/' + rest, '_blank', 'noopener,noreferrer');\n  });\n</script>\n</body>\n</html>\n";

// 未配置 / 留空 ALLOWED_HOSTS 时的默认白名单：只放行 GitHub 下载链路常见域名。
// 留空一律回落到这份具体白名单，绝不会被当成「允许所有」。
const DEFAULT_ALLOWED_HOSTS = 'github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com';
// 明确表示「允许所有主机」的唯一取值。不用空字符串（易误配、控制台难判断），
// 也不用 '*'（与 *.example.com 通配语法、shell glob、YAML 别名冲突）。
const ALLOW_ALL_HOSTS = 'all';
// 仓库版本号：package.json / index.html / 本常量三处必须一致，由 npm test 强制校验。
// 每次更新都必须同步递增这三处，并重新运行 npm run build。
const DEFAULT_APP_VERSION = '2.0.0';
// 首页底部备案位与版本号的注入锚点（index.html 内置，默认配置下首页逐字节不变）
const BEIAN_URL_DEFAULT = 'https://beian.miit.gov.cn/';
const BEIAN_PLACEHOLDER = '<span class="beian" id="beian" hidden></span>';
const VERSION_SPAN_RE = /(<span class="version"[^>]*>)v[^<]*(<\/span>)/;

// 逐跳头 / CF 注入头 / 凭据头 / 来源标识：不透传，否则上游拿到错误 Host、
// 泄露访客信息，或让上游的防盗链 / CORS 校验误判。
const DROP_HEADERS = [
  'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
  'cookie', 'referer', 'origin', 'forwarded', 'via',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker',
  'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip',
];

// 上游响应里不该原样交还浏览器的头：
//   set-cookie / clear-site-data 会污染代理域名下的会话与存储；
//   CSP / X-Frame-Options 会挡住被代理内容里的资源加载。
const DROP_RESPONSE_HEADERS = [
  'set-cookie', 'clear-site-data',
  'content-security-policy', 'content-security-policy-report-only',
  'x-frame-options',
];

const PROXY_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const CORS_ALLOW_METHODS = [...PROXY_METHODS, 'OPTIONS'].join(',');
const BODYLESS_METHODS = ['GET', 'HEAD'];
const NO_BODY_STATUSES = [204, 205, 304];

// 请求路径上反复用到的正则与查表集中到模块级，避免每次调用重新构造。
// 这些正则都不带 g（带 g 的只用于 String.replace，规范会重置 lastIndex），
// 无跨请求共享状态。
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV4_TAIL_RE = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX_GROUP_RE = /^[0-9a-f]{1,4}$/i;
const PRIVATE_SUFFIX_RE = /\.(localhost|local|internal|test|example|invalid|onion|arpa)$/;
const HTML_ESCAPE_RE = /[&<>"']/g;
const TITLE_RE = /<title>[\s\S]*?<\/title>/i;
const HTML_ESCAPE_MAP = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

// ---------------------------------------------------------------- SSRF 防护
// WHATWG URL 会把十进制 / 八进制 / 十六进制 IPv4（2130706433、0177.0.0.1、
// 0x7f000001）统一规范化成点分十进制，所以这里只需判断规范化后的 hostname。
function parseIPv4(h) {
  const m = IPV4_RE.exec(h);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.some((n) => n > 255) ? null : p;
}

function isPrivateIPv4(p) {
  const [a, b, c, d] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||      // 100.64.0.0/10 CGNAT（含阿里云元数据 100.100.100.200）
    (a === 169 && b === 254) ||                 // 链路本地 / AWS、Azure 元数据
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 255 && b === 255 && c === 255 && d === 255);
}

// 把 IPv6 文本展开成 8 个 16 位整数组，支持 `::` 压缩与尾部 IPv4。
function ipv6Groups(s) {
  let extra = [];
  const v4 = IPV4_TAIL_RE.exec(s);
  if (v4) {
    const p = parseIPv4(v4[0]);
    if (!p) return null;
    extra = [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
    s = s.slice(0, v4.index);
  }
  const dc = s.indexOf('::');
  let head = [], tail = [];
  if (dc >= 0) {
    if (s.indexOf('::', dc + 2) >= 0) return null;
    head = s.slice(0, dc).split(':').filter(Boolean);
    tail = s.slice(dc + 2).split(':').filter(Boolean);
  } else {
    head = s.split(':').filter(Boolean);
  }
  const num = (x) => (HEX_GROUP_RE.test(x) ? parseInt(x, 16) : NaN);
  const h = head.map(num), t = tail.map(num);
  if ([...h, ...t].some(Number.isNaN)) return null;
  if (dc >= 0) {
    const missing = 8 - h.length - t.length - extra.length;
    if (missing < 1) return null;
    return [...h, ...Array(missing).fill(0), ...t, ...extra];
  }
  const g = [...h, ...extra];
  return g.length === 8 ? g : null;
}

function isPrivateIPv6(g) {
  const [a, b, c, d, e, f, x, y] = g;
  if (g.every((n) => n === 0)) return true;                       // ::
  if (!a && !b && !c && !d && !e && !f && !x && y === 1) return true; // ::1
  if ((a & 0xfe00) === 0xfc00) return true;                       // fc00::/7 ULA
  if ((a & 0xffc0) === 0xfe80) return true;                       // fe80::/10 link-local
  if ((a & 0xff00) === 0xff00) return true;                       // ff00::/8 multicast
  if (a === 0x2001 && b === 0x0db8) return true;                  // 2001:db8::/32 文档地址
  // ::ffff:a.b.c.d（IPv4-mapped）与 ::a.b.c.d（IPv4-compatible）：按内嵌 IPv4 判定
  if (!a && !b && !c && !d && !e && (f === 0 || f === 0xffff)) {
    return isPrivateIPv4([(x >> 8) & 255, x & 255, (y >> 8) & 255, y & 255]);
  }
  return false;
}

function isPrivate(host) {
  // URL.hostname 对 IPv6 会带方括号，可能附带 %25zone 区域标识
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!h) return true;
  // 后缀正则已覆盖 .localhost / .local / ... / .arpa（含 .home.arpa），
  // 无需再逐条 endsWith；裸名没有前导点，只能精确匹配。
  if (h === 'localhost' || h === 'metadata.goog' || h === 'instance-data' ||
      PRIVATE_SUFFIX_RE.test(h)) return true;
  const p4 = parseIPv4(h);
  if (p4) return isPrivateIPv4(p4);
  if (h.includes(':')) {
    const g = ipv6Groups(h);
    return g ? isPrivateIPv6(g) : true; // 解析不了的 IPv6 一律拒绝，保守优先
  }
  return false;
}

// 逗号串与数组统一规范化：按逗号拆分（数组元素同样拆）、去空白、转小写、
// 丢弃空项与 JSON 空数组字面量 []。字符串 '[]' / 数组 [] / 全空逗号串都会被
// 压成 []，即「留空」；这样 'a,b'、['a','b']、['a,b'] 三者等价。
function normalizeHostRules(value) {
  const parts = Array.isArray(value)
    ? value.flatMap((s) => String(s).split(','))
    : String(value).split(',');
  return parts.map((s) => s.trim().toLowerCase()).filter((s) => s && s !== '[]');
}

// 规则解析：未配置 / 留空 → 默认白名单；单独填 "all" → []（允许所有）；其余 → 规则列表。
// 空值不再表示「允许所有」：控制台里一个空变量不会意外把服务变成开放代理。
function allowedHostRules(value) {
  if (value === undefined || value === null) return normalizeHostRules(DEFAULT_ALLOWED_HOSTS);
  const rules = normalizeHostRules(value);
  if (!rules.length) return normalizeHostRules(DEFAULT_ALLOWED_HOSTS);
  if (rules.length === 1 && rules[0] === ALLOW_ALL_HOSTS) return [];
  return rules;
}

function allowed(host, rules) {
  // rules 为空只可能来自「ALLOWED_HOSTS 单独填 all」，不是未配置、也不是留空
  if (!rules.length) return true;
  return rules.some((r) => {
    if (!r.startsWith('*.')) return host === r;
    const suffix = r.slice(2);
    return host === suffix || host.endsWith('.' + suffix);
  });
}

function escapeHtml(s) {
  return String(s).replace(HTML_ESCAPE_RE, (c) => HTML_ESCAPE_MAP[c]);
}

// 备案链接只接受 http/https，避免 javascript: / data: 之类的属性注入
function beianUrl(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) return BEIAN_URL_DEFAULT;
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : BEIAN_URL_DEFAULT;
  } catch {
    return BEIAN_URL_DEFAULT;
  }
}

function homeVersion(env) {
  const v = typeof env.APP_VERSION === 'string' ? env.APP_VERSION.trim() : '';
  return v || DEFAULT_APP_VERSION;
}

// 有首页自定义配置时必须走内嵌首页注入，否则 ASSETS 的静态 index.html 会让配置失效
function hasCustomHome(env) {
  const beian = typeof env.ICP_BEIAN === 'string' ? env.ICP_BEIAN.trim() : '';
  return Boolean(env.HOME_TITLE) || Boolean(beian) || homeVersion(env) !== DEFAULT_APP_VERSION;
}

function homeResponse(env = {}) {
  // 无首页自定义配置时原样返回注入的首页，保证 index.html 与线上首页逐字节一致
  let html = HOME_HTML;
  if (env.HOME_TITLE) {
    // 函数式 replacement：title 里的 $& 等不能被当成特殊替换序列
    html = html.replace(TITLE_RE, () => '<title>' + escapeHtml(env.HOME_TITLE) + '</title>');
  }
  const beian = typeof env.ICP_BEIAN === 'string' ? env.ICP_BEIAN.trim() : '';
  if (beian) {
    const link = '<a class="beian" id="beian" href="' + escapeHtml(beianUrl(env.ICP_BEIAN_URL)) +
      '" target="_blank" rel="noopener noreferrer nofollow">' + escapeHtml(beian) +
      '</a><span class="sep"> · </span>';
    html = html.replace(BEIAN_PLACEHOLDER, () => link);
  }
  const version = homeVersion(env);
  if (version !== DEFAULT_APP_VERSION) {
    html = html.replace(VERSION_SPAN_RE, (_m, open, close) => open + 'v' + escapeHtml(version) + close);
  }
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

function corsHeaders(env) {
  const h = {
    'access-control-allow-methods': CORS_ALLOW_METHODS,
    'access-control-allow-headers': '*',
    'access-control-expose-headers': '*',
    'access-control-max-age': '86400',
  };
  if (env.CORS !== '0') h['access-control-allow-origin'] = '*';
  return h;
}

// 把上游 3xx 的 Location 改回代理路径，避免浏览器跳出代理直连上游。
function proxyPath(location, base) {
  try {
    const p = new URL(location, base);
    if (p.protocol !== 'https:' && p.protocol !== 'http:') return null;
    return '/' + p.host + p.pathname + p.search;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env = {}) {
    // 最外层兜底：运行时异常转成可读文本，避免 Cloudflare 返回 Error 1101 白屏
    try {
      const u = new URL(request.url);

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(env) });
      }

      if (u.pathname === '/' || u.pathname === '/index.html') {
        // 标题 / 备案 / 版本号任一被自定义时以内嵌首页为准，
        // 否则 ASSETS 返回的静态 index.html 会覆盖这些配置
        if (hasCustomHome(env)) return homeResponse(env);
        if (typeof env.ASSETS?.fetch === 'function') {
          const r = await env.ASSETS.fetch(request).catch((e) => {
            console.warn('ASSETS.fetch failed, fallback to inline home:', e?.message || String(e));
            return null;
          });
          if (r && r.status === 200 && /text\/html/i.test(r.headers.get('content-type') || '')) {
            const h = new Headers(r.headers);
            h.set('x-robots-tag', 'noindex, nofollow');
            return new Response(r.body, { status: r.status, headers: h });
          }
        }
        return homeResponse(env);
      }

      // 浏览器自动请求不能当成上游域名去代理
      if (u.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      if (u.pathname === '/robots.txt') {
        return new Response('User-agent: *\nDisallow: /\n', {
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'x-robots-tag': 'noindex, nofollow',
          },
        });
      }
      if (!PROXY_METHODS.includes(request.method)) {
        return new Response('method not allowed', { status: 405 });
      }

      // 路径首段即上游域名；兼容 /https://host/x 与 /http:/host/x 两种写法
      const raw = (u.pathname.slice(1) + u.search).replace(/^(https?):\/*/i, '$1://');
      const target = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;

      let t;
      try { t = new URL(target); } catch { return new Response('链接格式不对', { status: 400 }); }
      if (t.protocol !== 'https:' && t.protocol !== 'http:') return new Response('只支持 http/https', { status: 400 });
      if (t.hostname === u.hostname || isPrivate(t.hostname)) return new Response('目标不允许', { status: 403 });

      const rules = allowedHostRules(env.ALLOWED_HOSTS);
      if (!allowed(t.hostname.toLowerCase(), rules)) return new Response('域名不在白名单', { status: 403 });

      const headers = new Headers(request.headers);
      DROP_HEADERS.forEach((k) => headers.delete(k));
      // Cloudflare 未来新增的注入头同样不该到达上游
      for (const k of [...headers.keys()]) if (k.startsWith('cf-')) headers.delete(k);
      // 要求上游返回未压缩内容：Workers 会自动解压响应体，若上游仍声明
      // content-encoding / content-length，浏览器会二次解压或等不到完整长度。
      headers.set('accept-encoding', 'identity');

      const init = { method: request.method, headers, redirect: 'manual' };
      if (!BODYLESS_METHODS.includes(request.method) && request.body) {
        init.body = request.body;
        // undici / Node 18+ 在 body 为 ReadableStream 时必须声明 duplex；
        // Workers 运行时忽略该字段，两种环境都能正确转发请求体。
        init.duplex = 'half';
      }

      let upstream;
      try {
        upstream = await fetch(new Request(t.href, init));
      } catch (e) {
        return new Response('上游拉取失败：' + (e?.message || String(e)), { status: 502 });
      }

      const out = new Headers(upstream.headers);
      DROP_RESPONSE_HEADERS.forEach((k) => out.delete(k));

      const loc = out.get('location');
      if (loc && upstream.status >= 300 && upstream.status < 400) {
        const rewritten = proxyPath(loc, t.href);
        if (rewritten) out.set('location', rewritten);
        else out.delete('location'); // javascript: / data: 等危险协议直接丢弃
      }
      // 兜底：上游无视 identity 仍返回压缩时，清掉编码与长度，避免响应体错乱
      if (out.has('content-encoding')) {
        out.delete('content-encoding');
        out.delete('content-length');
      }
      if (env.CORS !== '0') {
        out.set('access-control-allow-origin', '*');
        out.set('access-control-expose-headers', '*');
      }
      out.set('x-robots-tag', 'noindex, nofollow');

      const noBody = NO_BODY_STATUSES.includes(upstream.status) || request.method === 'HEAD';
      return new Response(noBody ? null : upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: out,
      });
    } catch (e) {
      const stack = e && (e.stack || e.message) ? (e.stack || e.message) : String(e);
      console.error('[cf-url-proxy] unhandled error:', stack);
      // 默认不把内部堆栈暴露给公网；排错时在 CF 变量里设 DEBUG=1
      const detail = env.DEBUG === '1' ? '\n\n' + stack : '';
      return new Response(
        'Worker 运行出错，请稍后重试。' + detail,
        { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }
      );
    }
  },
};

/* 说明
 * 1. 路径 /目标域名/路径 还原为 https://目标域名/路径，query 原样拼接。
 * 2. 回源固定 redirect: 'manual'，3xx 由 proxyPath 改写 Location 后交还浏览器，
 *    浏览器继续请求本站路径形成链式代理，下载不会中途跳到上游。
 * 3. Range 等请求头原样透传（仅删除 DROP_HEADERS），因此支持断点续传。
 * 4. Pages Advanced mode 会注入 env.ASSETS：根路径优先转发静态 index.html，
 *    ASSETS 不可用 / 非 HTML / 抛错时回退内嵌首页；纯 Worker 部署没有该绑定。
 * 5. 三种部署共用根目录 _worker.js，它是本文件注入 index.html 后的产物；
 *    修改逻辑或首页后必须运行 npm run build 重新生成，CI 会校验同步。
 * 6. ALLOWED_HOSTS：未设置 / 留空一律走 DEFAULT_ALLOWED_HOSTS；只有单独填 "all"
 *    才允许所有主机（返回空规则列表）；其余按白名单解析。空值不再表示开放代理。
 * 7. 正则 / 查表 / 小数组集中于模块级：请求路径不再重复构造；它们均无跨请求状态，
 *    CORS 方法串由 PROXY_METHODS 派生，避免两处硬编码漂移。
 * 8. 首页底部备案位与版本号：index.html 内置占位符，配置 ICP_BEIAN / ICP_BEIAN_URL /
 *    APP_VERSION 时由 homeResponse() 注入；未配置时首页与 index.html 逐字节一致。
 *    备案文本与链接都做 HTML 转义，链接仅放行 http/https。
 */
