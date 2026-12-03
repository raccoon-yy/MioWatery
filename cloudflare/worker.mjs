import { DurableObject } from 'cloudflare:workers';

const CATS = ['world', 'preset', 'persona', 'sticker', 'chat', 'voice', 'offline', 'other'];
const MAX_BODY = 6 * 1024 * 1024;
const MAX_WORK = 4 * 1024 * 1024;
const utf8 = new TextEncoder();
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const random = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const sha = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))), b => b.toString(16).padStart(2, '0')).join('');
const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Delete-Token,X-Admin-Key,X-Device-Id',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  }
});

async function body(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) fail(413, '内容太大');
  if (!request.body) return {};
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); fail(413, '内容太大'); }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(all) || '{}'); }
  catch { fail(400, '不是有效的 JSON'); }
}

function clean(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, '内容格式不对');
  const title = String(b.title || '').trim().slice(0, 40);
  if (!title) fail(400, '作品名不能为空');
  if (!Array.isArray(b.files) || !b.files.length) fail(400, '至少要有一个附件');
  if (b.files.length > 10) fail(400, '附件最多 10 个');
  let total = 0;
  const files = b.files.map(f => {
    if (!f || typeof f.data !== 'string' || !f.name) fail(400, '附件格式不对');
    const enc = f.enc === 'b' ? 'b' : 't';
    const size = enc === 'b' ? Math.floor(f.data.length * 3 / 4) : utf8.encode(f.data).length;
    total += size;
    return { name: String(f.name).replace(/[\\/\x00-\x1f]/g, '_').slice(0, 120), mime: String(f.mime || '').slice(0, 80), enc, size, data: f.data };
  });
  if (total > MAX_WORK) fail(400, '附件总共不能超过 4MB');
  const p = b.poster;
  const poster = p && typeof p === 'object' && String(p.name || '').trim()
    ? { name: String(p.name).trim().slice(0, 20), avatar: typeof p.avatar === 'string' && p.avatar.startsWith('data:image/') && p.avatar.length <= 40000 ? p.avatar : '' } : null;
  return { title, author: String(b.author || '').trim().slice(0, 30) || '佚名', cat: CATS.includes(b.cat) ? b.cat : 'other', desc: String(b.desc || '').trim().slice(0, 2000), poster, files };
}

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    const path = u.pathname.replace(/\/+$/, '') || '/';
    if (path === '/') return env.ASSETS.fetch(new Request(new URL('/index.html', u), request));
    if (path === '/admin') {
      return env.ASSETS.fetch(new Request(new URL('/admin.html', u), request));
    }
    if (path.startsWith('/api/')) {
      return env.REPO.get(env.REPO.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class Repository extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS works (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, cat TEXT NOT NULL,
        description TEXT NOT NULL, poster TEXT NOT NULL, files TEXT NOT NULL,
        ts INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, token_hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS works_time ON works(hidden, ts DESC);
      CREATE TABLE IF NOT EXISTS chunks (work_id TEXT, seq INTEGER, data TEXT NOT NULL, PRIMARY KEY(work_id, seq));
      CREATE TABLE IF NOT EXISTS likes (work_id TEXT, device TEXT, PRIMARY KEY(work_id, device));
      CREATE TABLE IF NOT EXISTS reports (work_id TEXT, ip TEXT, reason TEXT, ts INTEGER, PRIMARY KEY(work_id, ip));
      CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER, expires INTEGER);
    `);
  }

  rows(query, ...args) { return this.sql.exec(query, ...args).toArray(); }
  one(query, ...args) { return this.rows(query, ...args)[0]; }

  hit(key, limit, seconds) {
    const now = Date.now();
    this.sql.exec('DELETE FROM limits WHERE expires < ?', now);
    this.sql.exec(`INSERT INTO limits VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count=count+1`, key, now + seconds * 1000);
    if (this.one('SELECT count FROM limits WHERE key=?', key).count > limit) fail(429, '操作太频繁，稍后再试');
  }

  meta(w, device = '') {
    const { likes, liked } = this.one('SELECT count(*) AS likes, coalesce(max(device = ?), 0) AS liked FROM likes WHERE work_id=?', device, w.id);
    return { id: w.id, title: w.title, author: w.author, cat: w.cat, desc: w.description.slice(0, 200), ts: w.ts, poster: JSON.parse(w.poster), files: JSON.parse(w.files), likes, liked: !!liked };
  }

  async fetch(request) {
    try {
      if (request.method === 'OPTIONS') return json(null, 204);
      const salt = this.env.IP_SALT;
      if (!salt) fail(503, '仓库尚未配置 IP_SALT');
      const ip = await sha((request.headers.get('CF-Connecting-IP') || 'local') + salt);
      const rawDevice = (request.headers.get('X-Device-Id') || '').trim();
      const device = /^[0-9a-zA-Z_-]{8,64}$/.test(rawDevice) ? await sha('dev:' + rawDevice + salt) : '';
      const token = request.headers.get('X-Delete-Token') || '';
      const tokenHash = token ? await sha(token) : '';
      const admin = !!this.env.ADMIN_KEY && await sha(request.headers.get('X-Admin-Key') || '') === await sha(this.env.ADMIN_KEY);
      const data = request.method === 'POST' ? await body(request) : {};
      const uploadToken = request.method === 'POST' && new URL(request.url).pathname.replace(/\/+$/, '') === '/api/works' ? random(16) : '';
      const uploadHash = uploadToken ? await sha(uploadToken) : '';
      // All SQL mutations below are synchronous; no request can interleave a read/write pair.
      return this.route(request, { ip, device, tokenHash, admin, data, uploadToken, uploadHash });
    } catch (e) {
      if (!e.status) console.error('Repository request failed', e);
      return json({ error: e.status ? e.message : '服务器出错了' }, e.status || 500);
    }
  }

  route(request, auth) {
    const { ip, device, tokenHash, admin, data, uploadToken, uploadHash } = auth;
    const u = new URL(request.url), q = u.searchParams;
    const p = u.pathname.replace(/\/+$/, ''), m = request.method;
    this.hit('r:' + ip, 240, 60);

    if (m === 'GET' && p === '/api/health') {
      return json({ ok: true, name: 'xsj-repo', works: this.one('SELECT count(*) AS n FROM works WHERE hidden=0').n });
    }
    if (m === 'GET' && p === '/api/likes') {
      const ids = (q.get('ids') || '').split(',').filter(id => /^[0-9a-f]{12}$/.test(id)).slice(0, 50);
      const out = {};
      for (const id of ids) {
        const w = this.one('SELECT id,hidden,token_hash FROM works WHERE id=?', id);
        if (w && (!w.hidden || admin || w.token_hash === tokenHash)) {
          const r = this.one('SELECT count(*) AS likes, coalesce(max(device = ?), 0) AS liked FROM likes WHERE work_id=?', device, id);
          out[id] = { likes: r.likes, liked: !!r.liked };
        }
      }
      return json({ likes: out });
    }
    if (m === 'GET' && p === '/api/works') {
      const cat = q.get('cat') || '', kw = (q.get('q') || '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(100, parseInt(q.get('limit'), 10) || 30));
      const offset = Math.max(0, parseInt(q.get('offset'), 10) || 0);
      const where = "hidden=0 AND (?='' OR cat=?) AND (?='' OR instr(lower(title || ' ' || author),?)>0)";
      const args = [cat, cat, kw, kw];
      return json({ total: this.one('SELECT count(*) AS n FROM works WHERE ' + where, ...args).n,
        works: this.rows('SELECT * FROM works WHERE ' + where + ' ORDER BY ts DESC LIMIT ? OFFSET ?', ...args, limit, offset).map(w => this.meta(w, device)) });
    }
    if (m === 'POST' && p === '/api/works') {
      this.hit('u:' + ip, 10, 3600);
      const w = clean(data), id = random(6), ts = Date.now();
      const payload = JSON.stringify(w.files);
      const fileMeta = JSON.stringify(w.files.map(f => ({ name: f.name, size: f.size })));
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT INTO works VALUES (?,?,?,?,?,?,?,?,0,?)', id, w.title, w.author, w.cat, w.desc, JSON.stringify(w.poster), fileMeta, ts, uploadHash);
        // Chunk payloads to keep each SQLite row well below the platform value limit.
        for (let i = 0; i < payload.length; i += 60000) {
          this.sql.exec('INSERT INTO chunks VALUES (?,?,?)', id, i / 60000, payload.slice(i, i + 60000));
        }
      });
      return json({ id, token: uploadToken });
    }
    const match = p.match(/^\/api\/works\/([0-9a-f]{12})(?:\/(pack|report|like))?$/);
    if (match) {
      const [, id, action] = match;
      const w = this.one('SELECT * FROM works WHERE id=?', id);
      if (!w) fail(404, '作品不存在');
      const mine = !!tokenHash && tokenHash === w.token_hash;
      if (w.hidden && !mine && !admin) fail(404, '作品不存在或已被下架');
      if (m === 'GET' && (!action || action === 'pack')) {
        const files = JSON.parse(this.rows('SELECT data FROM chunks WHERE work_id=? ORDER BY seq', id).map(c => c.data).join(''));
        return json({ app: 'xsj-repo', v: 1, works: [{ title: w.title, author: w.author, cat: w.cat, desc: w.description, ts: w.ts, files }] });
      }
      if (m === 'POST' && action === 'like') {
        this.hit('l:' + ip, 120, 3600);
        if (!device) fail(400, '缺少设备标识');
        const want = data?.liked === undefined ? true : !!data.liked;
        if (want && this.one('SELECT count(*) AS n FROM likes WHERE work_id=?', id).n < 100000) {
          this.sql.exec('INSERT OR IGNORE INTO likes VALUES (?,?)', id, device);
        } else if (!want) this.sql.exec('DELETE FROM likes WHERE work_id=? AND device=?', id, device);
        const v = this.meta(w, device);
        return json({ likes: v.likes, liked: v.liked });
      }
      if (m === 'POST' && action === 'report') {
        this.hit('p:' + ip, 30, 3600);
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('INSERT OR IGNORE INTO reports VALUES (?,?,?,?)', id, ip, String(data?.reason || '').slice(0, 200), Date.now());
          if (this.one('SELECT count(*) AS n FROM reports WHERE work_id=?', id).n >= 3) this.sql.exec('UPDATE works SET hidden=1 WHERE id=?', id);
        });
        return json({ ok: true });
      }
      if (m === 'DELETE' && !action) {
        if (!mine && !admin) fail(403, '没有权限删除');
        this.ctx.storage.transactionSync(() => {
          for (const table of ['chunks', 'likes', 'reports']) this.sql.exec(`DELETE FROM ${table} WHERE work_id=?`, id);
          this.sql.exec('DELETE FROM works WHERE id=?', id);
        });
        return json({ ok: true });
      }
    }
    if (p.startsWith('/api/admin/')) {
      if (!admin) fail(403, '管理密钥不对');
      if (m === 'GET' && p === '/api/admin/list') {
        const works = this.rows('SELECT w.* FROM works w ORDER BY (SELECT count(*) FROM reports r WHERE r.work_id=w.id) DESC, ts DESC LIMIT 300');
        return json({ works: works.map(w => ({ ...this.meta(w), poster: JSON.parse(w.poster)?.name || '', hidden: !!w.hidden,
          reports: this.rows('SELECT reason,ts FROM reports WHERE work_id=? ORDER BY ts', w.id) })) });
      }
      const action = p.match(/^\/api\/admin\/([0-9a-f]{12})\/(hide|restore)$/);
      if (m === 'POST' && action) {
        if (!this.one('SELECT id FROM works WHERE id=?', action[1])) fail(404, '作品不存在');
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('UPDATE works SET hidden=? WHERE id=?', action[2] === 'hide' ? 1 : 0, action[1]);
          if (action[2] === 'restore') this.sql.exec('DELETE FROM reports WHERE work_id=?', action[1]);
        });
        return json({ ok: true });
      }
    }
    fail(404, '没有这个接口');
  }
}
