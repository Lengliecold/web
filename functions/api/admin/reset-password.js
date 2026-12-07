const COOKIE = 'af_sid';
const enc = new TextEncoder();
const TEMP_PASSWORD = '000000';

function parseCookies(request) {
  const raw = request.headers.get('Cookie') || '';
  const out = {};
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

function hexToBuf(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) arr[i] = parseInt(hex.substr(i * 2, 2), 16);
  return arr;
}

function bufToHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(bytes = 16) {
  return bufToHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBuf(saltHex), iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return bufToHex(bits);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return json({ error: '不支持的请求方法' }, 405);
  const token = parseCookies(request)[COOKIE];
  if (!token) return json({ error: '请先登录' }, 401);

  const now = Math.floor(Date.now() / 1000);
  const me = await env.DB.prepare(
    'SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires_at > ?2'
  ).bind(token, now).first();
  if (!me) return json({ error: '登录已失效，请重新登录' }, 401);
  if (me.role !== 'admin') return json({ error: '只有管理员可以重置密码' }, 403);

  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  if (!targetId) return json({ error: '缺少用户编号' }, 400);
  if (targetId === me.id) return json({ error: '不能重置自己的密码' }, 400);

  const target = await env.DB.prepare('SELECT id, role FROM users WHERE id = ?1').bind(targetId).first();
  if (!target) return json({ error: '用户不存在' }, 404);
  if (target.role === 'admin') return json({ error: '不能重置管理员账号' }, 403);

  const salt = randomHex(16);
  const pass = await hashPassword(TEMP_PASSWORD, salt);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass = ?1, salt = ?2 WHERE id = ?3').bind(pass, salt, targetId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(targetId)
  ]);
  return json({ ok: true, temporary: TEMP_PASSWORD });
}
