const COOKIE = 'af_sid';
const DEFAULT_SUPER = 'lenglliecold,lengliecold';

function parseCookies(request) {
  const raw = request.headers.get('Cookie') || '';
  const out = {};
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

function superNames(env) {
  return String(env.SUPER_ADMIN || DEFAULT_SUPER)
    .toLowerCase()
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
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
    'SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires_at > ?2'
  ).bind(token, now).first();
  if (!me) return json({ error: '登录已失效，请重新登录' }, 401);
  if (me.role !== 'admin') return json({ error: '只有管理员可以执行此操作' }, 403);
  if (!superNames(env).includes(String(me.username).toLowerCase())) {
    return json({ error: '只有超级管理员可以处置管理员账号' }, 403);
  }

  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  const mode = body.mode === 'freeze' ? 'freeze' : 'ban';
  if (!targetId) return json({ error: '缺少用户编号' }, 400);
  if (targetId === me.id) return json({ error: '不能处置自己的账号' }, 400);

  const target = await env.DB.prepare('SELECT id, username, role, banned FROM users WHERE id = ?1')
    .bind(targetId).first();
  if (!target) return json({ error: '用户不存在' }, 404);

  const reason = mode === 'freeze'
    ? '账号已冻结，请联系管理员'
    : (String(body.reason || '').trim().slice(0, 100) || '违反社区规则');

  await env.DB.batch([
    env.DB.prepare('UPDATE users SET banned = 1, banned_reason = ?1, banned_at = ?2 WHERE id = ?3')
      .bind(reason, now, targetId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(targetId)
  ]);
  return json({ ok: true, mode, username: target.username, reason });
}
