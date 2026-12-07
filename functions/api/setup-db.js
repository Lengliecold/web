const KEY = 'setup_0b6574370a4446a51d238719fa1ecbbc';
const STMTS = [
  "ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN banned_reason TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE users ADD COLUMN banned_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''",
  "CREATE TABLE IF NOT EXISTS friendships (id INTEGER PRIMARY KEY AUTOINCREMENT, requester_id INTEGER NOT NULL, addressee_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, UNIQUE(requester_id, addressee_id))",
  "CREATE INDEX IF NOT EXISTS idx_friendship_pair ON friendships(requester_id, addressee_id)",
  "CREATE INDEX IF NOT EXISTS idx_friendship_to ON friendships(addressee_id, status)",
  "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER NOT NULL, receiver_id INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, id)",
  "CREATE INDEX IF NOT EXISTS idx_messages_inbox ON messages(receiver_id, read_at)",
  "ALTER TABLE messages ADD COLUMN image TEXT NOT NULL DEFAULT ''"
];

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if ((url.searchParams.get('key') || '') !== KEY) {
    return new Response('not found', { status: 404 });
  }
  const results = [];
  for (const sql of STMTS) {
    try {
      await env.DB.prepare(sql).run();
      results.push({ ok: true, sql });
    } catch (e) {
      results.push({ ok: false, sql, error: String((e && e.message) || e) });
    }
  }
  const users = await env.DB.prepare("SELECT name FROM pragma_table_info('users')").all();
  const messages = await env.DB.prepare("SELECT name FROM pragma_table_info('messages')").all();
  return new Response(JSON.stringify({
    done: true,
    results,
    users: (users.results || []).map(r => r.name),
    messages: (messages.results || []).map(r => r.name)
  }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
