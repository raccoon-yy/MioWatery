import assert from 'node:assert/strict';
const base = process.env.TEST_URL || 'http://127.0.0.1:8787';
const admin = process.env.TEST_ADMIN_KEY || 'local-test-admin';
async function api(path, method = 'GET', data, headers = {}) {
  const r = await fetch(base + path, { method, headers: { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: data === undefined ? undefined : JSON.stringify(data) });
  return { status: r.status, data: r.status === 204 ? null : await r.json(), headers: r.headers };
}
const health = await api('/api/health');
assert.equal(health.status, 200);
assert.equal(health.data.ok, true);
assert.equal((await api('/api/works', 'POST', {})).status, 400);
assert.equal((await api('/api/admin/list')).status, 403);
const text = '测试附件🌊'.repeat(15000);
const created = await api('/api/works', 'POST', { title: 'Cloudflare部署验证', cat: 'world', files: [{ name: 'world.txt', enc: 't', data: text }] });
assert.equal(created.status, 200);
const { id, token } = created.data;
assert.match(id, /^[a-f0-9]{12}$/);
try {
  const pack = await api('/api/works/' + id + '/pack');
  assert.equal(pack.data.works[0].files[0].data, text);
  const listing = await api('/api/works?q=' + encodeURIComponent('Cloudflare部署验证'));
  assert.ok(listing.data.works.some(w => w.id === id));
  assert.equal(JSON.stringify(listing.data).includes(token), false);
  assert.equal((await api('/api/works/' + id, 'DELETE')).status, 403);
  assert.equal((await api('/api/works/' + id + '/like', 'POST', {})).status, 400);
  const device = { 'X-Device-Id': 'test-device-1234' };
  for (let i = 0; i < 2; i++) assert.equal((await api('/api/works/' + id + '/like', 'POST', { liked: true }, device)).data.likes, 1);
  assert.equal((await api('/api/likes?ids=' + id, 'GET', undefined, device)).data.likes[id].liked, true);
  assert.equal((await api('/api/works/' + id + '/like', 'POST', { liked: false }, device)).data.likes, 0);
  assert.equal((await api('/api/works/' + id + '/report', 'POST', { reason: '部署自检' })).status, 200);
  const ah = { 'X-Admin-Key': admin };
  assert.equal((await api('/api/admin/' + id + '/hide', 'POST', {}, ah)).status, 200);
  assert.equal((await api('/api/works/' + id)).status, 404);
  assert.equal((await api('/api/works/' + id, 'GET', undefined, { 'X-Delete-Token': token })).status, 200);
  assert.equal((await api('/api/admin/' + id + '/restore', 'POST', {}, ah)).status, 200);
  assert.equal((await api('/api/works/' + id)).status, 200);
  assert.equal((await api('/api/works', 'OPTIONS')).status, 204);
} finally {
  assert.equal((await api('/api/works/' + id, 'DELETE', undefined, { 'X-Delete-Token': token })).status, 200);
}
assert.equal((await api('/api/works/' + id)).status, 404);
const home = await fetch(base);
assert.equal(home.status, 200);
assert.ok((await home.text()).includes('const XR_DEFAULT_SERVER=location.origin;'));
assert.equal((await fetch(base + '/admin')).status, 200);
console.log('通过：首页、健康检查、上传、分块下载、列表、点赞去重、举报、管理、删除权限、CORS。');
