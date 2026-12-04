// 纯逻辑自检：mock fetch 顶替回源，不需要 Cloudflare 账号或网络。
// 运行：npm test（或 node scripts/test.mjs）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../_worker.js';

const HOME = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SRC = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const APP_VERSION = PKG.version;
// 代理逻辑用例不关心白名单，用明确的 "all" 放行所有上游域名；
// 白名单语义（默认 / 留空 / all / 自定义）由专门用例覆盖
const OPEN = { ALLOWED_HOSTS: 'all' };

const DEFAULT_RESPONDER = () => new Response('upstream-body', {
  status: 200,
  headers: { 'content-type': 'text/plain' },
});
let responder = DEFAULT_RESPONDER;
let captured = null;

const realFetch = globalThis.fetch;
globalThis.fetch = async (req, init) => {
  captured = { url: req.url, method: req.method, headers: new Headers(req.headers), init };
  return responder(req, init);
};

const req = (path, headers = {}, init = {}) =>
  new Request('https://down.example.com' + path, { headers, ...init });
let passed = 0;
const ok = (name) => { console.log('  ✓ ' + name); passed++; };

// 真实执行首页内联脚本，验证「输入链接 → 新窗口」的完整交互
function runHome(input, openReturnsNull = false) {
  const code = HOME.match(/<script>([\s\S]*?)<\/script>/)[1];
  let opened = null, href = null, handler = null, prevented = false;
  const inputEl = { value: input };
  const document = {
    getElementById: (id) => id === 'u' ? inputEl : { addEventListener: (ev, fn) => { handler = fn; } },
  };
  const window = { open: (url, target, feat) => { opened = { url, target, feat }; return openReturnsNull ? null : {}; } };
  const location = { set href(v) { href = v; } };
  new Function('document', 'window', 'location', code)(document, window, location);
  handler({ preventDefault() { prevented = true; } });
  return { opened, href, prevented };
}

try {
  console.log('\n[首页]');
  let res = await worker.fetch(req('/'), OPEN);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  const home = await res.text();
  assert.equal(home, HOME);
  assert.match(home, /请输入下载链接/);
  ok('根路径返回首页，内容与 index.html 逐字节一致，并带 noindex');

  const inline = home.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, '首页应有内联脚本');
  assert.doesNotThrow(() => new Function(inline[1]), '内联脚本必须语法有效');
  assert.match(inline[1], /window\.open/);
  assert.match(inline[1], /_blank/);
  assert.match(inline[1], /noreferrer/);
  assert.ok(!/location\s*\.\s*href\s*=/.test(inline[1]), '首页不得再用当前页跳转兜底');
  assert.match(home, /name="referrer" content="no-referrer"/);
  ok('内联交互脚本语法有效，新窗口带 noopener + noreferrer，旧窗口不跳转');

  assert.match(inline[1], /noopener/);
  assert.match(home, /name="referrer" content="no-referrer"/);
  ok('首页新窗口显式带 noopener，且页面禁用 referrer');

  for (const token of ['#121212', '#3b3b3b', '#414141', '#6f706f', '526px', '54px', '14vh', '64px']) {
    assert.ok(home.includes(token), `首页缺少截图参数 ${token}`);
  }
  ok('首页样式对齐截图（配色 / 526×54 / 距顶 14vh / 64px 按钮）');

  assert.match(home, /<footer class="footer">/);
  assert.match(home, /position: fixed; bottom: 14px/);
  assert.match(home, /text-align: center/);
  assert.match(home, /<span class="beian" id="beian" hidden><\/span>/);
  assert.match(home, new RegExp('<span class="version" id="version">v' +
    APP_VERSION.replace(/\./g, '\\.') + '</span>'));
  ok('首页底部居中备案位（默认隐藏）与版本号展示位齐备');

  assert.ok(SRC.includes(`const DEFAULT_APP_VERSION = '${APP_VERSION}'`),
    'src/worker.js 的 DEFAULT_APP_VERSION 必须与 package.json version 一致');
  assert.ok(home.includes(`v${APP_VERSION}`), 'index.html 展示的版本号必须与 package.json 一致');
  ok('版本号三处一致：package.json / src/worker.js / index.html');

  res = await worker.fetch(req('/'), { ICP_BEIAN: '粤ICP备12345678号' });
  let foot = await res.text();
  assert.match(foot, /粤ICP备12345678号/);
  assert.match(foot, /href="https:\/\/beian\.miit\.gov\.cn\/"/);
  assert.match(foot, /rel="noopener noreferrer nofollow"/);
  assert.ok(!foot.includes('<span class="beian" id="beian" hidden>'), '备案占位符应被替换');
  assert.match(foot, new RegExp('v' + APP_VERSION.replace(/\./g, '\\.') + '</span>'));
  ok('ICP_BEIAN 注入底部备案信息（默认工信部链接 + noopener）');

  res = await worker.fetch(req('/'), {
    ICP_BEIAN: '  粤ICP备87654321号  ',
    ICP_BEIAN_URL: 'https://example.com/beian',
  });
  foot = await res.text();
  assert.match(foot, />粤ICP备87654321号<\/a>/);
  assert.match(foot, /href="https:\/\/example\.com\/beian"/);
  ok('ICP_BEIAN 去空白，ICP_BEIAN_URL 可自定义链接');

  res = await worker.fetch(req('/'), {
    ICP_BEIAN: '<script>alert(1)</script>"\'',
    ICP_BEIAN_URL: 'javascript:alert(1)',
  });
  foot = await res.text();
  assert.match(foot, /&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;&#39;/);
  assert.ok(!foot.includes('<script>alert(1)'));
  assert.match(foot, /href="https:\/\/beian\.miit\.gov\.cn\/"/);
  ok('备案文本 HTML 转义，非法协议链接回落工信部，无属性注入');

  res = await worker.fetch(req('/'), { APP_VERSION: '9.9.9' });
  foot = await res.text();
  assert.match(foot, /<span class="version" id="version">v9\.9\.9<\/span>/);
  assert.ok(!foot.includes('v' + APP_VERSION + '</span>'));
  ok('APP_VERSION 覆盖首页版本号');

  res = await worker.fetch(req('/'), { APP_VERSION: APP_VERSION });
  assert.equal(await res.text(), HOME, '版本号等于默认值时首页仍与 index.html 逐字节一致');
  ok('APP_VERSION 等于默认值时首页保持逐字节一致');

  res = await worker.fetch(req('/'), { HOME_TITLE: 'a$&b' });
  assert.match(await res.text(), /<title>a\$&amp;b<\/title>/);
  ok('HOME_TITLE 含 $& 时不被 String.replace 特殊序列解释');

  const homeCases = [
    ['https://example.com/a.zip', '/example.com/a.zip'],
    ['example.com/a.zip', '/example.com/a.zip'],
    ['https://raw.githubusercontent.com/a/b.json?x=1', '/raw.githubusercontent.com/a/b.json?x=1'],
    ['https://example.com/', '/example.com/'],
    ['example.com:8080/x', '/example.com:8080/x'],
    ['//example.com/x', '/example.com/x'],
  ];
  for (const [input, expect] of homeCases) {
    const r = runHome(input);
    assert.equal(r.opened && r.opened.url, expect, `输入 ${input} 应跳到 ${expect}`);
    assert.equal(r.opened.target, '_blank');
    assert.equal(r.prevented, true);
  }
  ok('首页交互：6 种合法输入均在新窗口打开正确的代理路径');

  for (const bad of ['   ', 'ftp://example.com/x', 'javascript:alert(1)', 'mailto:a@b.com', 'data:text/html,x']) {
    const r = runHome(bad);
    assert.equal(r.opened, null, `非法输入 ${bad} 不应跳转`);
    assert.equal(r.href, null);
  }
  ok('首页交互：空输入与非 http(s) 协议不跳转，不静默改协议');

  const nullOpen = runHome('example.com/x', true);
  assert.equal(nullOpen.opened.url, '/example.com/x');
  assert.equal(nullOpen.href, null);
  ok('首页交互：noopener 使 open 返回 null 时，旧窗口仍不跳转');

  res = await worker.fetch(req('/index.html'), OPEN);
  assert.equal(await res.text(), HOME);
  ok('/index.html 同样返回首页');

  res = await worker.fetch(req('/'), { HOME_TITLE: '自定义标题XYZ' });
  assert.match(await res.text(), /<title>自定义标题XYZ<\/title>/);
  ok('HOME_TITLE 覆盖首页标题');

  res = await worker.fetch(req('/'), { HOME_TITLE: '' });
  assert.equal(await res.text(), HOME);
  ok('HOME_TITLE 为空字符串时回退原首页标题');

  res = await worker.fetch(req('/'), { HOME_TITLE: `<script>alert(1)</script>"'` });
  const xss = await res.text();
  assert.match(xss, /<title>&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;&#39;<\/title>/);
  assert.ok(!xss.includes('<title><script>'));
  ok('HOME_TITLE 转义 & < > " \'，无标签注入');

  console.log('\n[反向代理]');
  responder = DEFAULT_RESPONDER;
  res = await worker.fetch(req('/raw.githubusercontent.com/user/repo/main/index.json?x=1', {
    host: 'down.example.com', cookie: 'session=secret', 'cf-ray': 'abc123',
    'cf-ipcity': 'Beijing', referer: 'https://down.example.com/', origin: 'https://down.example.com',
    forwarded: 'for=1.2.3.4', via: '1.1 proxy',
    range: 'bytes=0-99', 'user-agent': 'curl/8',
  }), OPEN);
  assert.equal(res.status, 200);
  assert.equal(captured.url, 'https://raw.githubusercontent.com/user/repo/main/index.json?x=1');
  assert.equal(captured.headers.get('range'), 'bytes=0-99');
  assert.equal(captured.headers.get('accept-encoding'), 'identity');
  for (const k of ['host', 'cookie', 'cf-ray', 'cf-ipcity', 'referer', 'origin', 'forwarded', 'via']) {
    assert.equal(captured.headers.get(k), null, `请求头 ${k} 必须清理`);
  }
  ok('路径首段还原上游 URL + Range 透传 + 敏感头/来源头清理 + 强制 identity 编码');

  const allDropped = [
    'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'transfer-encoding', 'upgrade',
    'cookie', 'referer', 'origin', 'forwarded', 'via',
    'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker',
    'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip',
  ];
  const dirty = {};
  for (const k of allDropped) dirty[k] = 'leak-value';
  dirty['cf-custom-injected'] = 'leak-value';
  res = await worker.fetch(req('/example.com/x', dirty), OPEN);
  for (const k of [...allDropped, 'cf-custom-injected']) {
    assert.equal(captured.headers.get(k), null, `请求头 ${k} 必须清理`);
  }
  assert.equal(captured.headers.get('accept-encoding'), 'identity');
  ok(`逐项校验 ${allDropped.length} 个删除头 + cf-* 通配前缀，无敏感头泄漏`);

  res = await worker.fetch(req('/https://example.com/a?b=1'), OPEN);
  assert.equal(captured.url, 'https://example.com/a?b=1');
  ok('兼容 /https://host/path 完整链接写法');

  res = await worker.fetch(req('/http:/example.com/a'), OPEN);
  assert.equal(captured.url, 'http://example.com/a');
  ok('兼容 /http:/host/path 单斜杠写法');

  res = await worker.fetch(req('/example.com/x', {}, { method: 'HEAD' }), OPEN);
  assert.equal(captured.method, 'HEAD');
  assert.equal(res.status, 200);
  assert.equal(res.body, null);
  ok('HEAD 请求方法正确透传且响应不带 body');

  responder = async (r) => new Response(await r.text(), { status: 200 });
  res = await worker.fetch(req('/example.com/upload', { 'content-type': 'text/plain' }, {
    method: 'POST', body: 'payload-123',
  }), OPEN);
  assert.equal(captured.method, 'POST');
  assert.equal(await res.text(), 'payload-123');
  ok('POST 请求体经 duplex:half 完整转发（修复 ReadableStream 报错）');

  for (const [method, body] of [['PUT', 'put-body'], ['PATCH', 'patch-body'], ['DELETE', 'del-body']]) {
    responder = async (r) => new Response(await r.text(), { status: 200 });
    res = await worker.fetch(req('/example.com/' + method, { 'content-type': 'text/plain' }, {
      method, body,
    }), OPEN);
    assert.equal(captured.method, method);
    assert.equal(await res.text(), body);
  }
  ok('PUT / PATCH / DELETE 请求体同样经 duplex:half 转发');

  for (const status of [205, 304]) {
    responder = () => new Response(null, { status });
    res = await worker.fetch(req('/example.com/x'), OPEN);
    assert.equal(res.status, status);
    assert.equal(res.body, null);
  }
  ok('205 / 304 与 204 一样不构造响应体');

  responder = () => new Response(null, {
    status: 302, headers: { location: 'https://objects.githubusercontent.com/abc?sig=1' },
  });
  res = await worker.fetch(req('/github.com/owner/repo/releases/download/v1/app.zip'), OPEN);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/objects.githubusercontent.com/abc?sig=1');
  ok('上游 302 绝对 Location 改写回代理路径');

  responder = () => new Response(null, { status: 301, headers: { location: '/next/page' } });
  res = await worker.fetch(req('/example.com/a/b'), OPEN);
  assert.equal(res.headers.get('location'), '/example.com/next/page');
  ok('相对 Location 正确改写');

  responder = () => new Response(null, { status: 302, headers: { location: '//cdn.example.com/next' } });
  res = await worker.fetch(req('/example.com/a'), OPEN);
  assert.equal(res.headers.get('location'), '/cdn.example.com/next');
  ok('协议相对 Location（//host/path）正确改写');

  responder = () => new Response(null, { status: 302, headers: { location: 'javascript:alert(1)' } });
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.headers.get('location'), null);
  ok('危险协议 Location 直接丢弃，避免协议注入');

  responder = () => { throw new Error('boom'); };
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.status, 502);
  assert.match(await res.text(), /boom/);
  ok('回源失败返回 502 且带上游错误上下文');

  responder = () => new Response(null, { status: 204 });
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  ok('204 / 205 / 304 不构造响应体');

  responder = () => new Response('ok', { status: 200, headers: {
    'content-type': 'text/plain',
    'content-security-policy': "default-src 'self'",
    'content-security-policy-report-only': "default-src 'self'",
    'x-frame-options': 'DENY',
    'set-cookie': 'sid=1; Domain=upstream.com',
    'clear-site-data': '"cookies"',
    'content-length': '2',
  } });
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('access-control-expose-headers'), '*');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('content-length'), '2');
  for (const k of ['content-security-policy', 'content-security-policy-report-only',
                   'x-frame-options', 'set-cookie', 'clear-site-data']) {
    assert.equal(res.headers.get(k), null, `响应头 ${k} 必须清理`);
  }
  ok('CORS/暴露头/noindex 齐备，剥离上游 CSP、X-Frame-Options、Set-Cookie、Clear-Site-Data');

  responder = () => new Response('ok', { status: 200, headers: {
    'content-encoding': 'gzip', 'content-length': '999', 'content-type': 'text/plain',
  } });
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(res.headers.get('content-length'), null);
  ok('上游仍返回压缩时清掉 encoding/length，避免浏览器二次解压或长度不符');

  res = await worker.fetch(req('/example.com/x'), { ...OPEN, CORS: '0' });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('access-control-expose-headers'), null);
  ok('CORS=0 可关闭自动 CORS 头（含 expose-headers）');

  responder = () => new Response(null, {
    status: 302,
    headers: {
      location: '/next', 'content-encoding': 'gzip', 'content-length': '100',
      'content-range': 'bytes 0-9/100',
    },
  });
  res = await worker.fetch(req('/example.com/x'), OPEN);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/example.com/next');
  assert.equal(res.headers.get('content-encoding'), null);
  assert.equal(res.headers.get('content-length'), null);
  assert.equal(res.headers.get('content-range'), 'bytes 0-9/100');
  ok('302 响应同样清理压缩声明，其余响应头（content-range）原样透传');

  console.log('\n[ALLOWED_HOSTS：默认值 / 留空 / all / 自定义]');
  responder = DEFAULT_RESPONDER;

  // 未设置 → 默认 5 项白名单（绝不能被当成留空）
  const defaultHosts = [
    'github.com', 'raw.githubusercontent.com', 'gist.githubusercontent.com',
    'objects.githubusercontent.com', 'codeload.github.com', 'avatars.githubusercontent.com',
  ];
  for (const h of defaultHosts) {
    res = await worker.fetch(req('/' + h + '/x'), {});
    assert.equal(res.status, 200, `默认白名单应放行 ${h}`);
    assert.equal(captured.url, 'https://' + h + '/x');
  }
  ok('未配置时按默认白名单放行 GitHub 系主机（含 *.githubusercontent.com 子域）');

  for (const h of ['example.com', 'www.baidu.com', 'api.github.com', 'github.com.evil.com']) {
    const before = captured && captured.url;
    res = await worker.fetch(req('/' + h + '/x'), {});
    assert.equal(res.status, 403, `默认白名单应拒绝 ${h}`);
    assert.match(await res.text(), /域名不在白名单/);
    assert.equal(captured && captured.url, before, `${h} 被拒时不应发起回源`);
  }
  ok('未配置时非白名单域名 403，且不会发起回源');

  for (const env of [{ ALLOWED_HOSTS: undefined }, { ALLOWED_HOSTS: null }]) {
    res = await worker.fetch(req('/example.com/x'), env);
    assert.equal(res.status, 403, 'undefined / null 都视为未配置，走默认白名单');
  }
  ok('ALLOWED_HOSTS 值为 undefined / null 时仍走默认白名单，不退回开放代理');

  const dm = /const DEFAULT_ALLOWED_HOSTS = '([^']+)'/.exec(SRC);
  assert.ok(dm, 'src/worker.js 必须声明非空默认白名单常量');
  assert.equal(dm[1], 'github.com,raw.githubusercontent.com,*.githubusercontent.com,objects.githubusercontent.com,codeload.github.com');
  assert.ok(SRC.includes("const ALLOW_ALL_HOSTS = 'all'"), '必须声明明确的允许所有取值 all');
  assert.ok(!/ALLOW_ALL_HOSTS\s*=\s*'\*'/.test(SRC), '允许所有的取值不能是 *');
  ok('配置校验：默认白名单精确为 5 项且非空，允许所有的取值为明确的 "all"');

  // 留空（空串 / 空白 / 全空逗号串 / [] / 空数组字符串）一律回落默认白名单，
  // 绝不再表示「允许所有」——控制台里一个空变量不会意外把服务变成开放代理
  const emptyValues = ['', '   ', ',', ' , , ', '[]', [], [''], [' ', ',']];
  for (const v of emptyValues) {
    res = await worker.fetch(req('/example.com/x'), { ALLOWED_HOSTS: v });
    assert.equal(res.status, 403, `留空 ${JSON.stringify(v)} 应回落默认白名单并拒绝 example.com`);
    assert.match(await res.text(), /域名不在白名单/);
    res = await worker.fetch(req('/github.com/x'), { ALLOWED_HOSTS: v });
    assert.equal(res.status, 200, `留空 ${JSON.stringify(v)} 应仍放行默认白名单主机`);
  }
  ok('留空（空串 / 空白 / 全空逗号串 / [] / 空数组字符串）一律回落默认白名单，不再是不限制');

  // 明确的 "all" 才允许所有主机；大小写与首尾空格兼容
  for (const v of ['all', 'ALL', ' all ', 'All']) {
    res = await worker.fetch(req('/example.com/x'), { ALLOWED_HOSTS: v });
    assert.equal(res.status, 200, `${JSON.stringify(v)} 应允许所有主机`);
    assert.equal(captured.url, 'https://example.com/x');
  }
  ok('ALLOWED_HOSTS=all（含大小写与首尾空格）明确允许所有主机');

  // '*' 不是允许所有的取值：与 *.example.com 通配语法冲突，按普通规则处理
  res = await worker.fetch(req('/example.com/x'), { ALLOWED_HOSTS: '*' });
  assert.equal(res.status, 403);
  assert.match(await res.text(), /域名不在白名单/);
  ok('ALLOWED_HOSTS=* 不被识别为允许所有，按普通规则拒绝（请用 all）');

  // all 必须单独作为整个值：与其他域名混写时只是普通规则，不能意外开放
  for (const v of ['github.com,all', 'all,github.com', '*,all']) {
    res = await worker.fetch(req('/example.com/x'), { ALLOWED_HOSTS: v });
    assert.equal(res.status, 403, `${v} 不应意外开放代理`);
  }
  ok('all 与其他域名混写时不开放代理，避免误配');

  // 自定义非空白名单
  const custom = { ALLOWED_HOSTS: 'github.com,*.githubusercontent.com' };
  res = await worker.fetch(req('/www.baidu.com/'), custom);
  assert.equal(res.status, 403);
  res = await worker.fetch(req('/raw.githubusercontent.com/a/b.json'), custom);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/github.com/x'), custom);
  assert.equal(res.status, 200);
  ok('自定义白名单精确匹配并支持通配子域');

  const spaced = { ALLOWED_HOSTS: ' GitHub.COM , *.Example.COM , , ' };
  res = await worker.fetch(req('/github.com/x'), spaced);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/sub.example.com/x'), spaced);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/example.org/x'), spaced);
  assert.equal(res.status, 403);
  ok('自定义规则逐项 trim / 转小写，空项被忽略');

  const arrayComma = { ALLOWED_HOSTS: ['a.example.net', 'b.example.net, c.example.net'] };
  for (const h of ['a.example.net', 'b.example.net', 'c.example.net']) {
    res = await worker.fetch(req('/' + h + '/x'), arrayComma);
    assert.equal(res.status, 200, `数组元素内含逗号应拆出 ${h}`);
  }
  ok('数组元素内含逗号时同样按逗号拆分，与字符串写法等价');

  // 链式下载：302 改写后的下一跳同样受白名单约束
  responder = () => new Response(null, {
    status: 302, headers: { location: 'https://cdn.example.com/next' },
  });
  res = await worker.fetch(req('/github.com/owner/repo/releases/download/v1/app.zip'), {});
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/cdn.example.com/next');
  res = await worker.fetch(req('/cdn.example.com/next'), {});
  assert.equal(res.status, 403);
  ok('默认白名单下 302 改写后的下一跳若不在白名单会被 403，需在 ALLOWED_HOSTS 列出');
  responder = DEFAULT_RESPONDER;

  res = await worker.fetch(req('/down.example.com/x'), OPEN);
  assert.equal(res.status, 403);
  ok('拒绝代理自身域名，避免回环');

  res = await worker.fetch(req('/javascript:alert(1)'), OPEN);
  assert.equal(res.status, 400);
  ok('非法目标 URL 返回 400');

  res = await worker.fetch(req('/example.com/x', {}, { method: 'PROPFIND' }), OPEN);
  assert.equal(res.status, 405);
  ok('不在白名单的 HTTP 方法返回 405');

  res = await worker.fetch(req('/', {}, { method: 'OPTIONS' }), OPEN);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('access-control-allow-methods'), 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  assert.equal(res.headers.get('access-control-expose-headers'), '*');
  ok('OPTIONS 预检返回 204 + 完整 CORS 头');

  res = await worker.fetch(req('/', {}, { method: 'OPTIONS' }), OPEN);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('access-control-allow-methods'), 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  assert.equal(res.headers.get('access-control-allow-headers'), '*');
  assert.equal(res.headers.get('access-control-expose-headers'), '*');
  assert.equal(res.headers.get('access-control-max-age'), '86400');
  ok('OPTIONS 预检返回完整的 5 项 CORS 头');

  res = await worker.fetch(req('/', {}, { method: 'OPTIONS' }), { CORS: '0' });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  ok('CORS=0 下预检也不返回 ACAO');

  res = await worker.fetch(req('/', {}, { method: 'OPTIONS' }), { CORS: '0' });
  assert.equal(res.headers.get('access-control-allow-methods'), 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  assert.equal(res.headers.get('access-control-allow-headers'), '*');
  assert.equal(res.headers.get('access-control-max-age'), '86400');
  ok('CORS=0 只关闭 ACAO，预检的方法/头/缓存头保持不变');

  res = await worker.fetch(req('/favicon.ico'), OPEN);
  assert.equal(res.status, 204);
  res = await worker.fetch(req('/robots.txt'), OPEN);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(await res.text(), /Disallow: \//);
  ok('favicon / robots 不被误当上游域名');

  console.log('\n[SSRF 防护]');
  responder = DEFAULT_RESPONDER;
  const blockedHosts = [
    '127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.255.1',
    '169.254.169.254', '0.0.0.1', '100.64.0.1', '100.100.100.200',
    '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1',
    '224.0.0.1', '255.255.255.255',
    '2130706433', '0x7f000001', '0177.0.0.1',
    'localhost', 'foo.localhost', 'foo.local', 'foo.internal',
    'foo.test', 'foo.example', 'foo.invalid', 'metadata.goog',
    '[::1]', '[::]', '[fc00::1]', '[fd12:3456::1]', '[fe80::1]', '[ff02::1]',
    '[::ffff:7f00:1]', '[::ffff:127.0.0.1]',
  ];
  for (const h of blockedHosts) {
    res = await worker.fetch(req('/' + h + '/x'), OPEN);
    assert.equal(res.status, 403, `${h} 应被拒绝`);
  }
  ok(`拒绝 ${blockedHosts.length} 种内网/保留/元数据/变体地址（含 IPv6 ULA、link-local、IPv4-mapped、十进制 IP）`);

  const extraBlocked = [
    '192.0.0.1', '192.0.0.2', '198.19.0.1', '100.127.255.255',
    '[2001:db8::1]', '[::ffff:192.168.1.1]', '[::192.168.1.1]',
    'foo.onion', 'foo.arpa', 'foo.home.arpa', 'metadata.google.internal',
  ];
  for (const h of extraBlocked) {
    res = await worker.fetch(req('/' + h + '/x'), OPEN);
    assert.equal(res.status, 403, `${h} 应被拒绝`);
  }
  for (const h of ['172.15.0.1', '172.32.0.1', 'foo.localx', 'foo.example.com', '[::ffff:8.8.8.8]']) {
    res = await worker.fetch(req('/' + h + '/x'), OPEN);
    assert.equal(res.status, 200, `${h} 不应被误拦`);
  }
  ok(`补充 ${extraBlocked.length} 个保留段拦截用例，并确认 5 个相邻公网地址不被误拦`);

  // IPv6 zone 标识符不属于合法 URL host，由 URL 解析层直接 400 拒绝
  res = await worker.fetch(req('/[fe80::1%25eth0]/x'), OPEN);
  assert.equal(res.status, 400);
  ok('非法 IPv6 zone 标识符由 URL 解析层拒绝');

  for (const h of ['example.com', 'raw.githubusercontent.com', '8.8.8.8', '[2606:4700::1111]']) {
    res = await worker.fetch(req('/' + h + '/x'), OPEN);
    assert.equal(res.status, 200, `${h} 不应被误拦`);
  }
  ok('公网域名与公网 IP 不被误拦，代理主功能不受影响');

  console.log('\n[环境变量 / Pages Advanced mode]');
  let assetHit = false;
  const assetsEnv = {
    ...OPEN,
    ASSETS: {
      fetch: async () => {
        assetHit = true;
        return new Response('static-index', { status: 200, headers: { 'content-type': 'text/html' } });
      },
    },
  };
  res = await worker.fetch(req('/'), assetsEnv);
  assert.equal(assetHit, true);
  assert.equal(await res.text(), 'static-index');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  ok('Pages：根路径转发给 env.ASSETS 并补 noindex');

  assetHit = false;
  res = await worker.fetch(req('/raw.githubusercontent.com/a/b.json'), assetsEnv);
  assert.equal(res.status, 200);
  assert.equal(assetHit, false);
  ok('Pages：代理路径不误走静态资源');

  res = await worker.fetch(req('/'), {
    ASSETS: { fetch: async () => new Response('not-html', { status: 200, headers: { 'content-type': 'text/plain' } }) },
  });
  assert.equal(await res.text(), HOME);
  ok('Pages：ASSETS 非 HTML 时回退内嵌首页');

  res = await worker.fetch(req('/'), {
    ASSETS: { fetch: async () => { throw new Error('assets down'); } },
  });
  assert.equal(await res.text(), HOME);
  ok('Pages：ASSETS 抛错时回退内嵌首页');

  res = await worker.fetch(req('/'), {
    ASSETS: { fetch: async () => new Response('missing', {
      status: 404, headers: { 'content-type': 'text/html' },
    }) },
  });
  assert.equal(await res.text(), HOME);
  ok('Pages：ASSETS 返回非 200 时回退内嵌首页');

  assetHit = false;
  res = await worker.fetch(req('/'), { ...assetsEnv, HOME_TITLE: '配置了标题' });
  assert.equal(assetHit, false);
  assert.match(await res.text(), /<title>配置了标题<\/title>/);
  ok('HOME_TITLE 优先于 ASSETS，配置一定生效');

  assetHit = false;
  res = await worker.fetch(req('/'), { ...assetsEnv, ICP_BEIAN: '粤ICP备12345678号' });
  assert.equal(assetHit, false);
  assert.match(await res.text(), /粤ICP备12345678号/);
  ok('Pages：配置 ICP_BEIAN 时优先内嵌首页，ASSETS 不会覆盖备案信息');

  assetHit = false;
  res = await worker.fetch(req('/'), { ...assetsEnv, APP_VERSION: '9.9.9' });
  assert.equal(assetHit, false);
  assert.match(await res.text(), /v9\.9\.9/);
  ok('Pages：配置 APP_VERSION 时优先内嵌首页，ASSETS 不会覆盖版本号');

  console.log('\n[运行时兜底 / DEBUG]');
  const badReq = () => ({ url: 'not a url', method: 'GET', headers: new Headers() });
  res = await worker.fetch(badReq(), OPEN);
  assert.equal(res.status, 500);
  const safe = await res.text();
  assert.match(safe, /Worker 运行出错/);
  assert.ok(!safe.includes('TypeError') && !safe.includes('\n    at '), '默认不应泄露异常堆栈');
  ok('未预期异常转成可读文本，避免 Error 1101 白屏且不泄露堆栈');

  res = await worker.fetch(badReq(), { DEBUG: '1' });
  assert.equal(res.status, 500);
  assert.match(await res.text(), /TypeError|Invalid URL/);
  ok('DEBUG=1 时才输出异常堆栈，便于线上排错');

  console.log(`\n全部 ${passed} 项通过 ✅`);
} finally {
  globalThis.fetch = realFetch;
}
