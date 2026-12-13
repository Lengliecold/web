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
  const me = await env.DB.prepare(
    'SELECT u.id, u.username, u.role, u.pass, u.salt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires_at > ?2'
  ).bind(token, now).first();
  if (!me) return json({ error: '登录已失效，请重新登录' }, 401);
  if (me.role === 'admin') return json({ error: '管理员账号不能自助注销，请先移交管理员' }, 403);

  const body = await request.json().catch(() => ({}));
  const password = String(body.password || '');
  if (!password) return json({ error: '请输入当前密码确认' }, 400);
  const hash = await hashPassword(password, me.salt);
  if (hash !== me.pass) return json({ error: '密码不正确' }, 403);

  const anon = '已注销用户' + me.id + randomHex(2).toUpperCase();
  const salt = randomHex(16);
  const pass = await hashPassword(randomHex(24), salt);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET username = ?1, email = '', bio = '', avatar = '', pass = ?2, salt = ?3, banned = 1, banned_reason = '账号已注销', banned_at = ?4 WHERE id = ?5"
    ).bind(anon, pass, salt, now, me.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(me.id)
  ]);
  return json({ ok: true, display: anon });
}
