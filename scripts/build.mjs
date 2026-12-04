// 把 index.html 注入 src/worker.js，生成根目录 _worker.js（入库产物）与 dist/（Pages 部署目录）。
// --check 只比对不写入，供 CI 校验生成物与源码是否同步（必须先于 build 执行）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TEMPLATE = join(ROOT, 'src/worker.js');
const HOME_FILE = join(ROOT, 'index.html');
const OUTPUT = join(ROOT, '_worker.js');
const DIST = join(ROOT, 'dist');
const MARKER = '"__HOME_HTML__"';

const template = readFileSync(TEMPLATE, 'utf8');
// 统一换行：Windows 检出 CRLF 时不能让生成物与 CI 校验结果出现差异
const home = readFileSync(HOME_FILE, 'utf8').replace(/\r\n/g, '\n');

const hits = template.split(MARKER).length - 1;
if (hits !== 1) throw new Error(`src/worker.js 中 ${MARKER} 必须恰好出现 1 次，实际 ${hits} 次`);
// 函数式 replacement：字符串形式会把首页里的 $& / $' / $` / $$ 当成
// String.replace 的特殊替换序列解释，静默破坏生成物。
const output = template.replace(MARKER, () => JSON.stringify(home));

const distWorker = join(DIST, '_worker.js');
const distHome = join(DIST, 'index.html');

if (process.argv.includes('--check')) {
  let current;
  try {
    current = readFileSync(OUTPUT, 'utf8');
  } catch (e) {
    throw new Error(`缺少 ${OUTPUT}，请先运行 node scripts/build.mjs：${e.message}`, { cause: e });
  }
  if (current !== output) {
    console.error('✗ _worker.js 与 src/worker.js + index.html 不同步，请运行 node scripts/build.mjs 后重新提交');
    process.exit(1);
  }
  // dist/ 不入库，仅在已生成时校验，避免本地 check 因未 build 而误报
  if (existsSync(distWorker) || existsSync(distHome)) {
    if (!existsSync(distWorker) || !existsSync(distHome) ||
        readFileSync(distWorker, 'utf8') !== output || readFileSync(distHome, 'utf8') !== home) {
      console.error('✗ dist/ 与源码不同步，请重新运行 node scripts/build.mjs');
      process.exit(1);
    }
  }
  console.log(`✓ 生成物与源码同步（_worker.js ${Buffer.byteLength(output)} 字节）`);
} else {
  writeFileSync(OUTPUT, output);
  mkdirSync(DIST, { recursive: true });
  writeFileSync(distWorker, output);
  writeFileSync(distHome, home);
  console.log(`✓ 已生成 _worker.js + dist/（${Buffer.byteLength(output)} 字节，注入首页 ${Buffer.byteLength(home)} 字节）`);
}
