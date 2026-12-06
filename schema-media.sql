-- 福州鳌峰学校 · 论坛媒体字段升级（自定义头像 / 私聊图片）
-- 适用于已经执行过 schema-social.sql 的 D1 库。
-- 在 Cloudflare 控制台 → D1 → 数据库 → Console 逐条执行；
-- 若提示 duplicate column name，说明该列已存在，跳过该行继续即可。

-- 1. 用户头像（存压缩后的 data URL，约 200×200 JPEG）
ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT '';

-- 2. 私聊图片（消息正文可为空，图片单独存一列）
ALTER TABLE messages ADD COLUMN image TEXT NOT NULL DEFAULT '';
