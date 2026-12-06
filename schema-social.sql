-- 福州鳌峰学校 · 论坛增量升级（好友 / 私聊 / 个人简介 / 封禁）
-- 适用于已经建好表、且已有帖子数据的 D1 库。
-- 在 Cloudflare 控制台 → D1 → 数据库 → Console 中逐段执行。
-- 注意：SQLite 不支持 "ADD COLUMN IF NOT EXISTS"，
--       如果某列已存在会报 duplicate column name，跳过该行继续执行即可。

-- 1. 用户表补字段（个人简介、封禁状态）
ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN banned_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN banned_at INTEGER NOT NULL DEFAULT 0;

-- 如果当前 users 表还没有 email 列（早期版本），再执行这一句：
-- ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';

-- 2. 好友关系表
CREATE TABLE IF NOT EXISTS friendships (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL,
  addressee_id INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL DEFAULT 0,
  UNIQUE(requester_id, addressee_id)
);
CREATE INDEX IF NOT EXISTS idx_friendship_pair ON friendships(requester_id, addressee_id);
CREATE INDEX IF NOT EXISTS idx_friendship_to ON friendships(addressee_id, status);

-- 3. 私聊消息表
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id   INTEGER NOT NULL,
  receiver_id INTEGER NOT NULL,
  content     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_inbox ON messages(receiver_id, read_at);
