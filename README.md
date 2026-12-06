# 福州鳌峰学校 · 校园论坛

Cloudflare Pages + Pages Functions + D1 的校园论坛，含首页、论坛、个人主页、好友、私聊与管理员用户管理。

站点示例：https://aofeng.pages.dev/

## 功能

**论坛（`public/forum.html`）**
- 六个版块：公告通知（仅管理员发帖）、学习交流、校园生活、活动社团、失物招领、意见建议
- 发帖、楼层回复、点赞、搜索、分页、置顶 / 锁定 / 删除（管理员）
- 注册 / 登录 / 退出，PBKDF2（100000 次）口令散列，HttpOnly + Secure 会话 Cookie
- 注册人机验证：Cloudflare Turnstile（未配置 Secret 时自动跳过）

**个人主页（`public/profile.html`）**
- 头像（可上传自定义，压缩为 200×200 JPEG 存 D1；一键恢复默认校徽）、用户名、身份、加入时间、个人简介（可编辑，最多 200 字）
- 数据统计：帖子数、回复数、好友数
- 我的帖子列表；访问他人主页：`/profile.html#/u/<用户名>`
- 好友申请、接受 / 拒绝 / 撤回、删除好友、按用户名搜索用户
- 私聊：会话列表、未读数、消息气泡、发文字或图片、4 秒增量轮询、Enter 发送
- 聊天图片：发送前压缩（长边 1000px、JPEG 质量 0.7、≤135000 字符），气泡缩略显示，点击全屏灯箱查看
- 论坛导航与好友 / 会话列表同步显示对方头像
- 用户管理（仅管理员）：搜索用户、封禁 / 解封、查看封禁原因

**账号封禁**
- 管理员可在「个人主页 → 用户管理」封禁普通账号并填写原因
- 封禁会立即删除该账号的所有会话（强制下线），登录时返回封禁原因
- 被封禁账号无法登录、发帖、回复、点赞、加好友或私聊
- 管理员账号与当前账号不可被封禁，避免误锁后台

**已移除防调试**
- `forum.html`、`index.html` 中的 F12 / Ctrl+Shift+I/J/C / Ctrl+U 拦截与右键屏蔽已全部删除
- 页面可直接右键、查看源码、打开开发者工具

## 目录

```
aofeng-forum/
├─ functions/api/[[path]].js   # 全部后端接口（Pages Functions，路由 /api/*）
├─ public/
│  ├─ index.html               # 学校首页
│  ├─ forum.html               # 校园论坛
│  ├─ profile.html             # 个人主页 / 好友 / 私聊 / 用户管理
│  ├─ 1.webp                   # 校徽
│  └─ favicon.ico
├─ schema.sql                  # 全新建库脚本（会清表）
├─ schema-social.sql           # 增量升级：好友 / 私聊 / 封禁
└─ schema-media.sql            # 增量升级：头像 / 聊天图片
```

## 部署

1. 仓库结构保持 `functions/` + `public/`，Pages 构建输出目录填 `public`。
2. D1 数据库绑定到项目，变量名必须是 `DB`（生产环境）。
3. 建库：
   - 新库：在 D1 Console 执行 `schema.sql` 全部语句。
   - 已有数据的库：**按顺序**执行 `schema-social.sql`、`schema-media.sql`（逐条执行，遇到 duplicate column name 跳过该行即可）。
     - 只跑 social → 好友、私聊、封禁可用，但头像 / 聊天图片报 `no such column: avatar` / `image`。
     - 已跑过 social 的老库，只需再跑 `schema-media.sql`（新增 `users.avatar`、`messages.image`）。
4. 可选环境变量：
   - `ADMIN_KEY`：注册时填写该密钥可获得管理员身份；不配置时，首个注册用户自动成为管理员。
   - `TURNSTILE_SECRET`：Turnstile 服务端密钥；不配置则跳过人机验证。
5. 上传后 Retry deployment 生效。

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/meta` | 版块与全站统计 |
| GET | `/api/threads` | 帖子列表（`cat`、`q`、`page`） |
| GET | `/api/thread` | 帖子详情与回复（`id`、`page`） |
| POST | `/api/post` | 发帖 |
| POST | `/api/reply` | 回复 |
| POST | `/api/like` | 点赞 / 取消 |
| POST | `/api/register` | 注册（`username`、`email`、`password`、`turnstileToken`、`adminKey`） |
| POST | `/api/login` | 登录 |
| POST | `/api/logout` | 退出 |
| GET | `/api/me` | 当前用户（含 `bio`、`banned`） |
| GET | `/api/profile` | 个人主页（`u` 可传用户名或 id） |
| POST | `/api/profile/update` | 更新简介 / 头像（`bio`、`avatar`，avatar 传空串恢复默认） |
| GET | `/api/posts` | 用户帖子（`u`） |
| GET | `/api/users` | 搜索用户（`q`） |
| GET | `/api/friends` | 待处理申请、发出的申请、好友列表（含未读数） |
| POST | `/api/friend/request` | 发送好友申请（`userId`） |
| POST | `/api/friend/respond` | 处理申请（`requestId`、`action=accept/reject`） |
| POST | `/api/friend/remove` | 删除好友 / 撤回申请（`userId`） |
| GET | `/api/dm` | 拉取会话（`with`、`after` 增量） |
| POST | `/api/dm/send` | 发送私聊（`to`、`content` 或 `image`，仅好友） |
| GET | `/api/admin/users` | 用户列表（仅管理员，`q`、`page`） |
| POST | `/api/admin/ban` | 封禁账号（仅管理员，`userId`、`reason`） |
| POST | `/api/admin/unban` | 解封账号（仅管理员，`userId`） |
| POST | `/api/admin` | 帖子管理（置顶 / 锁定 / 删除 / 删回复） |

## 规则与限制

- 好友私聊：只有 `accepted` 状态的好友之间可以互发私信，单条文字最多 500 字；可只发图片。
- 图片格式仅接受 JPEG / PNG / WebP 的 base64 Data URL：头像上限 80000 字符（约 60KB），聊天图片上限 140000 字符（约 105KB）；后端校验前缀与长度，超限返回 400。
- 前端选图限制 8MB，压缩失败或压缩后仍超限会提示换一张；头像与聊天图片都只存压缩后的结果，不上传原图。
- 频率限制（进程内存级）：发帖 1 次 / 10 秒、回复 1 次 / 3 秒、私聊 15 条 / 30 秒、好友申请 20 次 / 小时、登录 5 次 / 5 分钟。
- 用户名 2–16 位，仅中英文、数字、下划线；密码 6–32 位；邮箱必填且唯一。
- 数据全部存 D1，会话 30 天过期。
