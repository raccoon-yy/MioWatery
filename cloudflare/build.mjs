import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const output = new URL('.cf-public/', root);
await mkdir(output, { recursive: true });
const html = await readFile(new URL('index.html', root), 'utf8');
const original = "const XR_DEFAULT_SERVER='https://repo.xiaoshui.top';";
if (!html.includes(original)) throw new Error('仓库默认地址已改变，请检查构建脚本');
await writeFile(new URL('index.html', output), html.replace(original, 'const XR_DEFAULT_SERVER=location.origin;'));
for (const file of ['manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png']) {
  await copyFile(new URL(file, root), new URL(file, output));
}
// Reuse the upstream admin UI so both backends stay compatible.
const python = await readFile(new URL('server/repo/server.py', root), 'utf8');
const admin = python.match(/ADMIN_HTML = r'''([\s\S]*?)'''/);
if (!admin) throw new Error('找不到上游管理页面');
await writeFile(new URL('admin.html', output), admin[1]);
await writeFile(new URL('_headers', output), '/*\n  X-Content-Type-Options: nosniff\n/index.html\n  Cache-Control: no-cache\n/sw.js\n  Cache-Control: no-cache\n/admin.html\n  Cache-Control: no-store\n');
console.log('已构建小手机；仓库默认使用本站 API。');
