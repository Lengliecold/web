const COOKIE = 'af_sid';
const enc = new TextEncoder();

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
  const user = await env.DB.prepare(
    'SELECT u.id, u.pass, u.salt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires_at > ?2'
  ).bind(token, now).first();
  if (!user) return json({ error: '登录已失效，请重新登录' }, 401);

  const body = await request.json().catch(() => ({}));
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  if (!oldPassword) return json({ error: '请输入当前密码' }, 400);
  if (newPassword.length < 6 || newPassword.length > 32) return json({ error: '新密码需 6–32 位' }, 400);
  if (newPassword === oldPassword) return json({ error: '新密码不能和当前密码相同' }, 400);

  const oldHash = await hashPassword(oldPassword, user.salt);
  if (oldHash !== user.pass) return json({ error: '当前密码不正确' }, 403);

  const salt = randomHex(16);
  const pass = await hashPassword(newPassword, salt);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass = ?1, salt = ?2 WHERE id = ?3').bind(pass, salt, user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND token <> ?2').bind(user.id, token)
  ]);
  return json({ ok: true });
}
