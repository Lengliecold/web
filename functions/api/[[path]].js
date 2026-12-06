const SESSION_COOKIE = 'af_sid';
const SESSION_DAYS = 30;
const SESSION_SEC = SESSION_DAYS * 86400;

const enc = new TextEncoder();

function json(data, status = 200, extraHeaders = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders
  };
  return new Response(JSON.stringify(data), { status, headers });
}

function fail(msg, status = 400) {
  return json({ error: msg }, status);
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

function parseCookies(request) {
  const raw = request.headers.get('cookie') || '';
  const out = {};
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function sessionCookie(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function currentUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.role, u.avatar, u.bio, u.banned, u.banned_reason,
            u.last_post_at, u.last_reply_at, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?1`
  ).bind(token).first();
  if (!row) return null;
  const now = Math.floor(Date.now() / 1000);
  if (row.expires_at < now) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?1').bind(token).run();
    return null;
  }
  return row;
}

function requireUser(user) {
  if (!user) throw new HttpError('请先登录', 401);
  if (user.banned) throw new HttpError('账号已被封禁：' + (user.banned_reason || '违反社区规则'), 403);
}

function cleanText(value, max) {
  if (typeof value !== 'string') throw new HttpError('参数格式不正确');
  const text = value.replace(/\r\n/g, '\n').trim();
  if (!text) throw new HttpError('内容不能为空');
  if (text.length > max) throw new HttpError(`内容超出长度限制（最多 ${max} 字）`);
  return text;
}

const IMAGE_DATA_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function cleanImage(value, max) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !IMAGE_DATA_RE.test(value)) throw new HttpError('图片格式不正确，请重新选择');
  if (value.length > max) throw new HttpError('图片太大了，请压缩后再试');
  return value;
}

const USERNAME_RE = /^[A-Za-z0-9_\u4e00-\u9fa5]{2,16}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const rateMap = new Map();

function rateKey(prefix, key) {
  return prefix + ':' + key;
}

function checkRate(key, limit, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  let entry = rateMap.get(key);
  if (!entry) entry = { count: 0, start: now };
  if (now - entry.start > windowSec) {
    entry = { count: 0, start: now };
  }
  if (entry.count >= limit) {
    const wait = windowSec - (now - entry.start);
    throw new HttpError(`请求过于频繁，请等待 ${wait} 秒`, 429);
  }
  entry.count += 1;
  rateMap.set(key, entry);
}

async function handleMeta(env) {
  const cats = await env.DB.prepare(
    `SELECT c.id, c.slug, c.name, c.description,
       (SELECT COUNT(*) FROM threads t WHERE t.category_id = c.id) AS thread_count
     FROM categories c ORDER BY c.sort ASC, c.id ASC`
  ).all();
  const stats = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM threads) AS threads,
            (SELECT COUNT(*) FROM replies) AS replies,
            (SELECT COUNT(*) FROM users) AS members`
  ).first();
  return json({ categories: cats.results || [], stats: stats || {} });
}

async function handleThreads(url, env) {
  const cat = (url.searchParams.get('cat') || '').trim();
  const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const size = 20;
  const offset = (page - 1) * size;

  const where = [];
  const params = [];
  if (cat) { where.push('c.slug = ?'); params.push(cat); }
  if (q) { where.push("(t.title LIKE ? OR t.content LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM threads t JOIN categories c ON c.id = t.category_id ${clause}`
  ).bind(...params).first();

  const rows = await env.DB.prepare(
    `SELECT t.id, t.title, t.created_at, t.updated_at, t.reply_count, t.views, t.pinned, t.locked,
            u.username, c.slug AS cat_slug, c.name AS cat_name,
            (SELECT r.content FROM replies r WHERE r.thread_id = t.id ORDER BY r.floor DESC LIMIT 1) AS last_reply,
            (SELECT u2.username FROM replies r2 JOIN users u2 ON u2.id = r2.user_id
              WHERE r2.thread_id = t.id ORDER BY r2.floor DESC LIMIT 1) AS last_user
     FROM threads t
     JOIN users u ON u.id = t.user_id
     JOIN categories c ON c.id = t.category_id
     ${clause}
     ORDER BY t.pinned DESC, t.updated_at DESC
     LIMIT ? OFFSET ?`
  ).bind(...params, size, offset).all();

  return json({ items: rows.results || [], total: total ? total.n : 0, page, size });
}

async function handleThread(url, env, user) {
  const id = parseInt(url.searchParams.get('id') || '0', 10);
  if (!id) throw new HttpError('缺少帖子编号');
  const rawPage = url.searchParams.get('page') || url.searchParams.get('rpPage') || '1';
  const rpPage = Math.max(1, parseInt(rawPage, 10) || 1);
  const rpSize = 50;
  const rpOffset = (rpPage - 1) * rpSize;

  const thread = await env.DB.prepare(
    `SELECT t.*, u.username, u.role AS author_role, c.slug AS cat_slug, c.name AS cat_name,
       (SELECT COUNT(*) FROM likes l WHERE l.thread_id = t.id) AS like_count
     FROM threads t
     JOIN users u ON u.id = t.user_id
     JOIN categories c ON c.id = t.category_id
     WHERE t.id = ?1`
  ).bind(id).first();
  if (!thread) throw new HttpError('帖子不存在或已被删除', 404);

  await env.DB.prepare('UPDATE threads SET views = views + 1 WHERE id = ?1').bind(id).run();

  const replies = await env.DB.prepare(
    `SELECT r.id, r.content, r.floor, r.created_at, u.username, u.role
     FROM replies r JOIN users u ON u.id = r.user_id
     WHERE r.thread_id = ?1
     ORDER BY r.floor ASC
     LIMIT ? OFFSET ?`
  ).bind(id, rpSize, rpOffset).all();

  let liked = false;
  if (user) {
    const row = await env.DB.prepare('SELECT id FROM likes WHERE thread_id = ?1 AND user_id = ?2')
      .bind(id, user.id).first();
    liked = !!row;
  }

  return json({
    thread: { ...thread, views: thread.views + 1, liked },
    replies: replies.results || [],
    rpPage,
    rpSize,
    total: thread.reply_count
  });
}

async function handleCreateThread(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const now = Math.floor(Date.now() / 1000);
  checkRate(rateKey('post', String(user.id)), 1, 10);

  const title = cleanText(body.title, 80);
  const content = cleanText(body.content, 8000);
  if (title.length < 4) throw new HttpError('标题至少 4 个字');

  const cat = await env.DB.prepare('SELECT id, slug FROM categories WHERE slug = ?1').bind(body.cat).first();
  if (!cat) throw new HttpError('版块不存在');
  if (cat.slug === 'notices' && user.role !== 'admin') throw new HttpError('「公告通知」仅管理员可发布', 403);

  const res = await env.DB.prepare(
    `INSERT INTO threads (category_id, user_id, title, content, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)`
  ).bind(cat.id, user.id, title, content, now).run();

  await env.DB.prepare('UPDATE users SET last_post_at = ?1 WHERE id = ?2').bind(now, user.id).run();
  return json({ ok: true, id: res.meta.last_row_id });
}

async function handleReply(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const now = Math.floor(Date.now() / 1000);
  checkRate(rateKey('reply', String(user.id)), 1, 3);

  const threadId = parseInt(body.threadId, 10);
  if (!threadId) throw new HttpError('缺少帖子编号');
  const content = cleanText(body.content, 4000);

  const thread = await env.DB.prepare('SELECT id, locked FROM threads WHERE id = ?1').bind(threadId).first();
  if (!thread) throw new HttpError('帖子不存在', 404);
  if (thread.locked) throw new HttpError('该帖已被锁定，无法回复', 403);

  const floorRow = await env.DB.prepare(
    'SELECT COALESCE(MAX(floor), 0) + 1 AS next FROM replies WHERE thread_id = ?1'
  ).bind(threadId).first();

  await env.DB.batch([
    env.DB.prepare('INSERT INTO replies (thread_id, user_id, content, floor, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(threadId, user.id, content, floorRow.next, now),
    env.DB.prepare('UPDATE threads SET reply_count = reply_count + 1, updated_at = ?1 WHERE id = ?2')
      .bind(now, threadId),
    env.DB.prepare('UPDATE users SET last_reply_at = ?1 WHERE id = ?2').bind(now, user.id)
  ]);

  return json({ ok: true });
}

async function handleLike(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const threadId = parseInt(body.threadId, 10);
  if (!threadId) throw new HttpError('缺少帖子编号');

  const exists = await env.DB.prepare('SELECT id FROM likes WHERE thread_id = ?1 AND user_id = ?2')
    .bind(threadId, user.id).first();

  if (exists) {
    await env.DB.prepare('DELETE FROM likes WHERE id = ?1').bind(exists.id).run();
  } else {
    await env.DB.prepare('INSERT INTO likes (thread_id, user_id) VALUES (?1, ?2)').bind(threadId, user.id).run();
  }

  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM likes WHERE thread_id = ?1').bind(threadId).first();
  const liked = await env.DB.prepare('SELECT id FROM likes WHERE thread_id = ?1 AND user_id = ?2')
    .bind(threadId, user.id).first();

  return json({ liked: !!liked, count: count.n });
}

async function verifyTurnstile(env, token) {
  if (!env.TURNSTILE_SECRET) return;
  const value = String(token || '').trim();
  if (!value) throw new HttpError('请先完成人机验证');
  const form = new URLSearchParams();
  form.set('secret', env.TURNSTILE_SECRET);
  form.set('response', value);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form
  });
  const data = await res.json().catch(() => ({}));
  if (!data.success) throw new HttpError('人机验证未通过，请刷新后重试', 400);
}

async function handleRegister(request, env) {
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const email = String(body.email || '').trim().toLowerCase();

  if (!USERNAME_RE.test(username)) throw new HttpError('用户名需 2–16 位，仅限中英文、数字、下划线');
  if (password.length < 6 || password.length > 32) throw new HttpError('密码需 6–32 位');
  if (!EMAIL_RE.test(email)) throw new HttpError('邮箱格式不正确');
  if (email.length > 120) throw new HttpError('邮箱过长');

  checkRate(rateKey('register', email), 5, 3600);
  await verifyTurnstile(env, body.turnstileToken);

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?1').bind(username).first();
  if (existing) throw new HttpError('该用户名已被占用', 409);

  const mailTaken = await env.DB.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first();
  if (mailTaken) throw new HttpError('该邮箱已被注册', 409);

  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  let role = 'user';
  const adminKey = String(env.ADMIN_KEY || '').trim();
  if (adminKey) {
    if (String(body.adminKey || '').trim() === adminKey) role = 'admin';
  } else if (total.n === 0) {
    role = 'admin';
  }

  const salt = randomHex(16);
  const pass = await hashPassword(password, salt);
  const now = Math.floor(Date.now() / 1000);

  const res = await env.DB.prepare(
    `INSERT INTO users (username, email, pass, salt, role, created_at, last_post_at, last_reply_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0)`
  ).bind(username, email, pass, salt, role, now).run();

  const token = randomHex(32);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, ?3)')
    .bind(token, res.meta.last_row_id, now + SESSION_SEC).run();

  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  headers.append('Set-Cookie', sessionCookie(token, SESSION_SEC));
  return new Response(JSON.stringify({ ok: true, user: { id: res.meta.last_row_id, username, role, bio: '', banned: 0 } }), { status: 200, headers });
}

async function handleLogin(request, env) {
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) throw new HttpError('请输入用户名和密码');
  checkRate(rateKey('login', username), 5, 300);

  const user = await env.DB.prepare('SELECT id, username, role, pass, salt, avatar, bio, banned, banned_reason FROM users WHERE username = ?1')
    .bind(username).first();
  if (!user) throw new HttpError('用户名或密码不正确', 401);

  const pass = await hashPassword(password, user.salt);
  if (pass !== user.pass) throw new HttpError('用户名或密码不正确', 401);
  if (user.banned) throw new HttpError('该账号已被封禁：' + (user.banned_reason || '违反社区规则') + '。如有疑问请联系管理员', 403);

  const now = Math.floor(Date.now() / 1000);
  const token = randomHex(32);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, ?3)')
    .bind(token, user.id, now + SESSION_SEC).run();

  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  headers.append('Set-Cookie', sessionCookie(token, SESSION_SEC));
  return new Response(JSON.stringify({
    ok: true,
    user: { id: user.id, username: user.username, role: user.role, avatar: user.avatar || '', bio: user.bio || '', banned: user.banned ? 1 : 0 }
  }), { status: 200, headers });
}

async function handleLogout(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?1').bind(token).run();
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  headers.append('Set-Cookie', sessionCookie('', 0));
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}

async function handleAdmin(request, env, user) {
  requireUser(user);
  if (user.role !== 'admin') throw new HttpError('只有管理员可以执行此操作', 403);
  const body = await request.json().catch(() => ({}));
  const action = body.action;
  const threadId = parseInt(body.threadId, 10);

  if (action === 'deleteThread') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM replies WHERE thread_id = ?1').bind(threadId),
      env.DB.prepare('DELETE FROM likes WHERE thread_id = ?1').bind(threadId),
      env.DB.prepare('DELETE FROM threads WHERE id = ?1').bind(threadId)
    ]);
    return json({ ok: true });
  }

  if (action === 'pin' || action === 'lock') {
    const thread = await env.DB.prepare('SELECT pinned, locked FROM threads WHERE id = ?1').bind(threadId).first();
    if (!thread) throw new HttpError('帖子不存在', 404);
    const field = action === 'pin' ? 'pinned' : 'locked';
    await env.DB.prepare(`UPDATE threads SET ${field} = ?1 WHERE id = ?2`)
      .bind(thread[field] ? 0 : 1, threadId).run();
    return json({ ok: true });
  }

  if (action === 'deleteReply') {
    const replyId = parseInt(body.replyId, 10);
    const reply = await env.DB.prepare('SELECT thread_id FROM replies WHERE id = ?1').bind(replyId).first();
    if (!reply) throw new HttpError('回复不存在', 404);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM replies WHERE id = ?1').bind(replyId),
      env.DB.prepare('UPDATE threads SET reply_count = MAX(reply_count - 1, 0) WHERE id = ?1').bind(reply.thread_id)
    ]);
    return json({ ok: true });
  }

  throw new HttpError('未知操作');
}

/* ---------- 个人主页 · 好友 · 私聊 · 账号管理 ---------- */

async function findUser(env, key, viewer) {
  const raw = String(key || '').trim();
  if (!raw) throw new HttpError('缺少用户参数');
  const byId = /^\d+$/.test(raw);
  const row = await env.DB.prepare(
    byId
      ? `SELECT id, username, role, avatar, bio, banned, banned_reason, created_at FROM users WHERE id = ?1`
      : `SELECT id, username, role, avatar, bio, banned, banned_reason, created_at FROM users WHERE username = ?1`
  ).bind(byId ? parseInt(raw, 10) : raw).first();
  if (!row) throw new HttpError('用户不存在', 404);
  return row;
}

function shapeUser(row, viewer) {
  const isAdminViewer = viewer && viewer.role === 'admin';
  const out = {
    id: row.id,
    username: row.username,
    role: row.role,
    avatar: row.avatar || '',
    bio: row.bio || '',
    created_at: row.created_at
  };
  if (isAdminViewer) {
    out.banned = row.banned ? 1 : 0;
    out.banned_reason = row.banned_reason || '';
  }
  return out;
}

async function friendRow(env, a, b) {
  return await env.DB.prepare(
    `SELECT * FROM friendships
     WHERE (requester_id = ?1 AND addressee_id = ?2) OR (requester_id = ?2 AND addressee_id = ?1)
     LIMIT 1`
  ).bind(a, b).first();
}

async function requireFriend(env, a, b) {
  const row = await friendRow(env, a, b);
  if (!row || row.status !== 'accepted') throw new HttpError('你们还不是好友，先加好友再私聊', 403);
  return row;
}

async function handleProfile(url, env, user) {
  requireUser(user);
  const key = url.searchParams.get('u');
  let target;
  if (key) target = await findUser(env, key, user);
  else target = await findUser(env, user.id, user);

  const stats = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM threads WHERE user_id = ?1) AS threads,
            (SELECT COUNT(*) FROM replies WHERE user_id = ?1) AS replies,
            (SELECT COUNT(*) FROM friendships
              WHERE status = 'accepted' AND (requester_id = ?1 OR addressee_id = ?1)) AS friends
     FROM users WHERE id = ?1`
  ).bind(target.id).first();

  let relation = 'self';
  let requestId = 0;
  if (target.id !== user.id) {
    const f = await friendRow(env, user.id, target.id);
    if (f && f.status === 'accepted') relation = 'friends';
    else if (f) {
      relation = f.requester_id === user.id ? 'outgoing' : 'incoming';
      requestId = f.id;
    } else relation = 'none';
  }

  return json({
    user: shapeUser(target, user),
    stats: stats || { threads: 0, replies: 0, friends: 0 },
    relation,
    requestId,
    isSelf: target.id === user.id,
    isAdmin: user.role === 'admin',
    viewerBanned: user.banned ? 1 : 0
  });
}

async function handleProfileUpdate(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const hasBio = body.bio !== undefined;
  const hasAvatar = body.avatar !== undefined;
  if (!hasBio && !hasAvatar) throw new HttpError('没有需要更新的内容');

  let bio = typeof body.bio === 'string' ? body.bio.replace(/\r\n/g, '\n').trim() : '';
  if (hasBio && bio.length > 200) throw new HttpError('简介最多 200 字');
  const avatar = hasAvatar ? cleanImage(body.avatar, 80000) : null;

  if (hasBio && hasAvatar) {
    await env.DB.prepare('UPDATE users SET bio = ?1, avatar = ?2 WHERE id = ?3').bind(bio, avatar, user.id).run();
  } else if (hasBio) {
    await env.DB.prepare('UPDATE users SET bio = ?1 WHERE id = ?2').bind(bio, user.id).run();
  } else {
    await env.DB.prepare('UPDATE users SET avatar = ?1 WHERE id = ?2').bind(avatar, user.id).run();
  }
  return json({ ok: true, bio: hasBio ? bio : (user.bio || ''), avatar: hasAvatar ? avatar : (user.avatar || '') });
}

async function handleUserSearch(url, env, user) {
  requireUser(user);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 20);
  if (!q) return json({ items: [] });
  const rows = await env.DB.prepare(
    `SELECT id, username, role, avatar, bio FROM users
     WHERE username LIKE ?1 AND id <> ?2
     ORDER BY CASE WHEN username = ?3 THEN 0 ELSE 1 END, id ASC
     LIMIT 12`
  ).bind(`%${q}%`, user.id, q).all();
  const items = rows.results || [];
  const out = [];
  for (const r of items) {
    const f = await friendRow(env, user.id, r.id);
    let relation = 'none';
    if (f && f.status === 'accepted') relation = 'friends';
    else if (f) relation = f.requester_id === user.id ? 'outgoing' : 'incoming';
    out.push({ ...shapeUser(r, user), relation });
  }
  return json({ items: out });
}

async function handleFriends(env, user) {
  requireUser(user);
  const incoming = await env.DB.prepare(
    `SELECT f.id AS request_id, f.created_at, u.id, u.username, u.role, u.avatar, u.bio
     FROM friendships f JOIN users u ON u.id = f.requester_id
     WHERE f.addressee_id = ?1 AND f.status = 'pending'
     ORDER BY f.created_at DESC`
  ).bind(user.id).all();

  const outgoing = await env.DB.prepare(
    `SELECT f.id AS request_id, f.created_at, u.id, u.username, u.role, u.avatar, u.bio
     FROM friendships f JOIN users u ON u.id = f.addressee_id
     WHERE f.requester_id = ?1 AND f.status = 'pending'
     ORDER BY f.created_at DESC`
  ).bind(user.id).all();

  const friends = await env.DB.prepare(
    `SELECT u.id, u.username, u.role, u.avatar, u.bio, u.created_at,
       (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id AND m.receiver_id = ?1 AND m.read_at = 0) AS unread,
       (SELECT CASE WHEN m.content = '' THEN '［图片］' ELSE m.content END FROM messages m
          WHERE (m.sender_id = ?1 AND m.receiver_id = u.id) OR (m.sender_id = u.id AND m.receiver_id = ?1)
          ORDER BY m.id DESC LIMIT 1) AS last_msg,
       (SELECT m.created_at FROM messages m
          WHERE (m.sender_id = ?1 AND m.receiver_id = u.id) OR (m.sender_id = u.id AND m.receiver_id = ?1)
          ORDER BY m.id DESC LIMIT 1) AS last_at
     FROM friendships f
     JOIN users u ON u.id = CASE WHEN f.requester_id = ?1 THEN f.addressee_id ELSE f.requester_id END
     WHERE f.status = 'accepted' AND (f.requester_id = ?1 OR f.addressee_id = ?1)
     ORDER BY COALESCE(last_at, 0) DESC, u.username ASC`
  ).bind(user.id).all();

  return json({
    incoming: incoming.results || [],
    outgoing: outgoing.results || [],
    friends: friends.results || []
  });
}

async function handleFriendRequest(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  if (!targetId) throw new HttpError('缺少用户编号');
  if (targetId === user.id) throw new HttpError('不能添加自己为好友');
  checkRate(rateKey('friend', String(user.id)), 20, 3600);

  const target = await env.DB.prepare('SELECT id, username, banned FROM users WHERE id = ?1').bind(targetId).first();
  if (!target) throw new HttpError('用户不存在', 404);
  if (target.banned) throw new HttpError('该账号已被封禁，无法添加好友', 403);

  const existing = await friendRow(env, user.id, targetId);
  if (existing) {
    if (existing.status === 'accepted') throw new HttpError('对方已经是你的好友');
    if (existing.requester_id === user.id) throw new HttpError('好友申请已发送，等待对方处理');
    throw new HttpError('对方已向你发送好友申请，去「好友」页处理吧');
  }

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    'INSERT INTO friendships (requester_id, addressee_id, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)'
  ).bind(user.id, targetId, 'pending', now).run();
  return json({ ok: true });
}

async function handleFriendRespond(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const requestId = parseInt(body.requestId, 10);
  const accept = body.action === 'accept';
  if (!requestId) throw new HttpError('缺少申请编号');

  const row = await env.DB.prepare('SELECT * FROM friendships WHERE id = ?1').bind(requestId).first();
  if (!row) throw new HttpError('该申请已失效', 404);
  if (row.addressee_id !== user.id) throw new HttpError('无权处理该申请', 403);

  const now = Math.floor(Date.now() / 1000);
  if (accept) {
    await env.DB.prepare("UPDATE friendships SET status = 'accepted', updated_at = ?1 WHERE id = ?2")
      .bind(now, requestId).run();
  } else {
    await env.DB.prepare('DELETE FROM friendships WHERE id = ?1').bind(requestId).run();
  }
  return json({ ok: true, accepted: accept });
}

async function handleFriendRemove(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  if (!targetId) throw new HttpError('缺少用户编号');
  await env.DB.prepare(
    `DELETE FROM friendships
     WHERE (requester_id = ?1 AND addressee_id = ?2) OR (requester_id = ?2 AND addressee_id = ?1)`
  ).bind(user.id, targetId).run();
  return json({ ok: true });
}

async function handleDm(url, env, user) {
  requireUser(user);
  const withId = parseInt(url.searchParams.get('with') || '0', 10);
  if (!withId) throw new HttpError('缺少聊天对象');
  if (withId === user.id) throw new HttpError('不能和自己私聊');
  const after = parseInt(url.searchParams.get('after') || '0', 10) || 0;
  await requireFriend(env, user.id, withId);

  const other = await env.DB.prepare('SELECT id, username, role, avatar, bio, banned FROM users WHERE id = ?1')
    .bind(withId).first();
  if (!other) throw new HttpError('用户不存在', 404);

  const pair = `((m.sender_id = ?1 AND m.receiver_id = ?2) OR (m.sender_id = ?2 AND m.receiver_id = ?1))`;
  let rows;
  if (after > 0) {
    rows = await env.DB.prepare(
      `SELECT m.id, m.sender_id, m.receiver_id, m.content, m.image, m.created_at, m.read_at
       FROM messages m WHERE ${pair} AND m.id > ?3 ORDER BY m.id ASC LIMIT 100`
    ).bind(user.id, withId, after).all();
  } else {
    rows = await env.DB.prepare(
      `SELECT m.id, m.sender_id, m.receiver_id, m.content, m.image, m.created_at, m.read_at
       FROM messages m WHERE ${pair} ORDER BY m.id DESC LIMIT 100`
    ).bind(user.id, withId).all();
    rows.results = (rows.results || []).slice().reverse();
  }

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare('UPDATE messages SET read_at = ?1 WHERE sender_id = ?2 AND receiver_id = ?3 AND read_at = 0')
    .bind(now, withId, user.id).run();

  return json({
    user: { id: other.id, username: other.username, role: other.role, avatar: other.avatar || '', bio: other.bio || '' },
    items: rows.results || []
  });
}

async function handleDmSend(request, env, user) {
  requireUser(user);
  const body = await request.json().catch(() => ({}));
  const to = parseInt(body.to, 10);
  if (!to) throw new HttpError('缺少聊天对象');
  if (to === user.id) throw new HttpError('不能给自己发私信');
  await requireFriend(env, user.id, to);
  checkRate(rateKey('dm', String(user.id)), 15, 30);

  const target = await env.DB.prepare('SELECT id, banned FROM users WHERE id = ?1').bind(to).first();
  if (!target) throw new HttpError('用户不存在', 404);
  if (target.banned) throw new HttpError('对方账号已被封禁', 403);

  const image = cleanImage(body.image, 140000);
  let content = '';
  if (typeof body.content === 'string') {
    const text = body.content.replace(/\r\n/g, '\n').trim();
    if (text.length > 500) throw new HttpError('内容超出长度限制（最多 500 字）');
    content = text;
  }
  if (!content && !image) throw new HttpError('消息不能为空');

  const now = Math.floor(Date.now() / 1000);
  const res = await env.DB.prepare(
    'INSERT INTO messages (sender_id, receiver_id, content, image, created_at, read_at) VALUES (?1, ?2, ?3, ?4, ?5, 0)'
  ).bind(user.id, to, content, image, now).run();
  return json({ ok: true, id: res.meta.last_row_id, created_at: now });
}

async function handleUserPosts(url, env, user) {
  requireUser(user);
  const key = url.searchParams.get('u');
  const target = key ? await findUser(env, key, user) : user;
  const rows = await env.DB.prepare(
    `SELECT t.id, t.title, t.created_at, t.updated_at, t.reply_count, t.views, t.pinned, t.locked,
            c.name AS cat_name, c.slug AS cat_slug
     FROM threads t JOIN categories c ON c.id = t.category_id
     WHERE t.user_id = ?1 ORDER BY t.created_at DESC LIMIT 30`
  ).bind(target.id).all();
  return json({ items: rows.results || [] });
}

async function handleAdminUsers(url, env, user) {
  requireUser(user);
  if (user.role !== 'admin') throw new HttpError('只有管理员可以查看用户列表', 403);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 20);
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const size = 30;
  const clause = q ? 'WHERE username LIKE ?1 OR email LIKE ?1' : '';
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users ${clause}`)
    .bind(...(q ? [`%${q}%`] : [])).first();
  const rows = await env.DB.prepare(
    `SELECT id, username, email, role, bio, created_at, banned, banned_reason, banned_at,
       (SELECT COUNT(*) FROM threads t WHERE t.user_id = users.id) AS thread_count,
       (SELECT COUNT(*) FROM replies r WHERE r.user_id = users.id) AS reply_count
     FROM users ${clause}
     ORDER BY banned DESC, id DESC
     LIMIT ? OFFSET ?`
  ).bind(...(q ? [`%${q}%`] : []), size, (page - 1) * size).all();
  return json({ items: rows.results || [], total: total ? total.n : 0, page, size });
}

async function handleAdminBan(request, env, user) {
  requireUser(user);
  if (user.role !== 'admin') throw new HttpError('只有管理员可以封禁账号', 403);
  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  if (!targetId) throw new HttpError('缺少用户编号');
  if (targetId === user.id) throw new HttpError('不能封禁自己');

  const target = await env.DB.prepare('SELECT id, role FROM users WHERE id = ?1').bind(targetId).first();
  if (!target) throw new HttpError('用户不存在', 404);
  if (target.role === 'admin') throw new HttpError('不能封禁管理员账号', 403);

  const reason = String(body.reason || '').trim().slice(0, 100) || '违反社区规则';
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET banned = 1, banned_reason = ?1, banned_at = ?2 WHERE id = ?3')
      .bind(reason, now, targetId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(targetId)
  ]);
  return json({ ok: true });
}

async function handleAdminUnban(request, env, user) {
  requireUser(user);
  if (user.role !== 'admin') throw new HttpError('只有管理员可以解封账号', 403);
  const body = await request.json().catch(() => ({}));
  const targetId = parseInt(body.userId, 10);
  if (!targetId) throw new HttpError('缺少用户编号');
  await env.DB.prepare("UPDATE users SET banned = 0, banned_reason = '', banned_at = 0 WHERE id = ?1")
    .bind(targetId).run();
  return json({ ok: true });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  const method = request.method.toUpperCase();

  try {
    if (!env.DB) {
      return fail('后端尚未配置数据库（请在 Cloudflare Pages 中绑定 D1，变量名为 DB）', 503);
    }

    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': url.origin,
          'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': 'Content-Type',
          'access-control-allow-credentials': 'true'
        }
      });
    }

    const user = await currentUser(request, env);

    switch (path) {
      case '':
      case 'meta':
        return await handleMeta(env);

      case 'threads':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleThreads(url, env);

      case 'thread':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleThread(url, env, user);

      case 'post':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleCreateThread(request, env, user);

      case 'reply':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleReply(request, env, user);

      case 'like':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleLike(request, env, user);

      case 'register':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleRegister(request, env);

      case 'login':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleLogin(request, env);

      case 'logout':
        return await handleLogout(request, env);

      case 'me':
        return json({
          user: user ? {
            id: user.id,
            username: user.username,
            role: user.role,
            avatar: user.avatar || '',
            bio: user.bio || '',
            banned: user.banned ? 1 : 0,
            banned_reason: user.banned_reason || ''
          } : null
        });

      case 'profile':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleProfile(url, env, user);

      case 'profile/update':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleProfileUpdate(request, env, user);

      case 'users':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleUserSearch(url, env, user);

      case 'posts':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleUserPosts(url, env, user);

      case 'friends':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleFriends(env, user);

      case 'friend/request':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleFriendRequest(request, env, user);

      case 'friend/respond':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleFriendRespond(request, env, user);

      case 'friend/remove':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleFriendRemove(request, env, user);

      case 'dm':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleDm(url, env, user);

      case 'dm/send':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleDmSend(request, env, user);

      case 'admin/users':
        if (method !== 'GET') return fail('不支持的请求方法', 405);
        return await handleAdminUsers(url, env, user);

      case 'admin/ban':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleAdminBan(request, env, user);

      case 'admin/unban':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleAdminUnban(request, env, user);

      case 'admin':
        if (method !== 'POST') return fail('不支持的请求方法', 405);
        return await handleAdmin(request, env, user);

      default:
        return fail('接口不存在', 404);
    }
  } catch (err) {
    if (err instanceof HttpError) return fail(err.message, err.status);
    console.error(err);
    return fail('服务器开小差了：' + (err && err.message ? err.message : '未知错误'), 500);
  }
}
