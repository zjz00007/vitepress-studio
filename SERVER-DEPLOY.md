# 服务端部署（A 档：单站点 / 小团队）

> 目标：一台服务器、一个 VitePress 站点、一个 Studio 服务。浏览器登录后改文章 / 配置 / 构建发布。
>
> **两种部署方式任选**：Docker（推荐，环境与进程守护都打包好，见第 1~5 节）或 npx + systemd（服务器已装 Node.js 时更轻，见第 6 节）。两者功能完全一致。
>
> **默认本地模式完全不变**：不加 `--server` 时仍然只监听 `127.0.0.1`、无认证、自动打开浏览器。

---

## 1. 部署后长什么样

```
浏览器 ──HTTPS──► Caddy ──► Studio :4839
                    │          ├── 登录 / 账号 / 会话（SQLite）
                    │          ├── 内容 / 栏目 / 媒体 / 配置
                    │          └── 构建 / 发布 / 诊断
                    │
                    └──► VitePress 预览 :5388（由 forward_auth 保护）
```

- 内容与站点配置仍以**文件系统**为准：`site/` 目录就是 VitePress 项目，Git 可回滚。
- 只有 **Studio 自身管理数据**进 SQLite：`data/studio.db`（用户 / 会话 / 登录限流 / 审计 / 预留设置）。
- **不要多副本**：文件系统与 SQLite 都是单机写模型，一个站点只能跑一个 Studio 实例（容器或进程）。

---

## 2. 准备服务器

最低建议：

| 项 | 建议 |
| --- | --- |
| 系统 | Debian 12 / Ubuntu 22.04+ |
| 内存 | 2 GB（构建 VitePress 时 1 GB 会紧张） |
| 磁盘 | 20 GB+ |
| 软件 | Docker Engine + Compose 插件、Caddy；**不用 Docker 时**改为 Node.js ≥ 20、Caddy |
| 域名 | `studio.example.com`、`preview.example.com` 解析到服务器 |

防火墙只放行 `22`、`80`、`443`。**不要**把 `4839` / `5388` 直接暴露到公网。

---

## 3. 目录与站点

在服务器上准备：

```bash
mkdir -p /opt/vitepress-studio
cd /opt/vitepress-studio
# 把本项目（Dockerfile / src / package.json ...）放进来
# 站点单独放 site/
```

`site/` 必须是**已经能构建的 VitePress 项目**，并且包含 `node_modules/vitepress`：

```bash
cd /opt/vitepress-studio/site
npm ci          # 已有 package-lock.json
# 或 npm install
```

> Studio 通过 `createRequire(site/package.json)` 定位站点自己的 VitePress，不会把 VitePress 版本锁死在镜像里。

目录权限：容器内以 `node`（uid 1000）运行，挂载目录要可写：

```bash
sudo mkdir -p /opt/vitepress-studio/data
sudo chown -R 1000:1000 /opt/vitepress-studio/site /opt/vitepress-studio/data
```

---

## 4. 配置 .env

```bash
cd /opt/vitepress-studio
cp .env.example .env
```

至少改这几项：

```dotenv
VP_STUDIO_PUBLIC_URL=https://studio.example.com
VP_STUDIO_PREVIEW_PUBLIC_URL=https://preview.example.com
VP_STUDIO_ADMIN_USER=admin
VP_STUDIO_ADMIN_PASSWORD=换成至少6位的强密码
```

如果预览用独立域名 + Caddy `forward_auth`，还要把预览域名加进 Host 白名单：

```dotenv
VP_STUDIO_ALLOWED_HOSTS=preview.example.com
```

> `VP_STUDIO_ADMIN_PASSWORD` 只在 `users` 表为空时用于创建第一个管理员。
> 首次登录成功后建议从 `.env` 删除或改掉，避免明文长期留在服务器上。

---

## 5. 启动

```bash
cd /opt/vitepress-studio
docker compose build
docker compose up -d
docker compose logs -f studio
```

健康检查：

```bash
curl http://127.0.0.1:4839/api/health
# {"ok":true,"uptime":...}
```

---

## 6. 不用 Docker：npx + systemd（轻量部署）

服务器上已经有 Node.js ≥ 20 时，可以不起容器，把 Studio 当普通 Node 服务跑。账号、会话、审计、发布、备份等功能与 Docker 版**完全一致**，区别只是运行环境和进程守护要自己准备。

### 6.1 前提

- Node.js ≥ 20（`node -v`）。
- 站点已能构建：`cd /opt/my-site && npm ci`（Studio 用**站点自己的** VitePress，不额外带一份）。
- `better-sqlite3` 是原生模块：有预编译包时直接装；若安装报错，先装构建工具：

  ```bash
  sudo apt install -y python3 make g++
  ```

- 反向代理（Caddy / Nginx），公网只放 80/443（见第 7 节）。

### 6.2 先手动跑通

```bash
cd /opt/my-site
VP_STUDIO_SERVER=1 \
VP_STUDIO_PUBLIC_URL=https://studio.example.com \
VP_STUDIO_ADMIN_USER=admin \
VP_STUDIO_ADMIN_PASSWORD='换成至少6位的强密码' \
npx -y vitepress-studio@0.6.0 --cwd /opt/my-site
```

> 包尚未发布到 npm 时，先把仓库放到服务器（如 `/opt/vitepress-studio`）并 `npm ci && npm run build`，再把命令换成 `node /opt/vitepress-studio/bin/vp-studio.mjs --cwd /opt/my-site`；也可以用 `npm pack` 生成 tarball 后按本地包安装。除入口不同外，参数与行为完全一样。

- **固定版本号**（`@0.6.0`）：npx 不写版本会每次解析最新版，升级不可控。
- `VP_STUDIO_SERVER=1` 等价于 `--server`，同时默认 no-open、信任反代头、禁用初始化向导。
- 首次启动会用 `VP_STUDIO_ADMIN_PASSWORD` 创建管理员；之后把它从环境里删掉。
- 确认服务正常：

  ```bash
  curl http://127.0.0.1:4839/api/health
  # {"ok":true,"uptime":...}
  ```

- 停止：`Ctrl+C`。

> 长期运行不建议依赖 npx 的临时目录，下面用「全局安装 + systemd」。

### 6.3 安装并交给 systemd

```bash
sudo npm i -g vitepress-studio@0.6.0
which vp-studio        # 记下路径，常见 /usr/bin/vp-studio 或 /usr/local/bin/vp-studio
```

> 未发布 npm 时用本地目录安装：`sudo npm i -g /opt/vitepress-studio`（需先在该目录 `npm ci && npm run build`），同样会生成 `vp-studio` 命令。

创建运行用户（也可以直接用现有用户，但推荐单独账号）：

```bash
sudo useradd --system --home /opt/my-site --shell /usr/sbin/nologin vpstudio
sudo chown -R vpstudio:vpstudio /opt/my-site
```

管理员密码放独立 env 文件（权限 600）：

```bash
sudo install -m 600 -o root -g root /dev/null /etc/vitepress-studio.env
sudo tee /etc/vitepress-studio.env >/dev/null <<'EOF'
VP_STUDIO_ADMIN_USER=admin
VP_STUDIO_ADMIN_PASSWORD=换成至少6位的强密码
EOF
```

`/etc/systemd/system/vitepress-studio.service`：

```ini
[Unit]
Description=VitePress Studio (server mode)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=vpstudio
Group=vpstudio
WorkingDirectory=/opt/my-site
EnvironmentFile=-/etc/vitepress-studio.env
Environment=VP_STUDIO_SERVER=1
Environment=VP_STUDIO_HOST=127.0.0.1
Environment=VP_STUDIO_PORT=4839
Environment=VP_STUDIO_PUBLIC_URL=https://studio.example.com
ExecStart=/usr/bin/vp-studio --cwd /opt/my-site
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

> `ExecStart` 的路径按 `which vp-studio` 的实际结果改。systemd 的 PATH 很窄，不要只写 `vp-studio`。

启动并查看日志：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vitepress-studio
sudo systemctl status vitepress-studio
journalctl -u vitepress-studio -f
```

- 账号库默认在 `/opt/my-site/.vitepress/.studio/studio.db`；想放到别处加 `Environment=VP_STUDIO_DATA_DIR=/var/lib/vitepress-studio`（目录要先建好并 chown 给运行用户）。
- 首次登录成功后，把 `VP_STUDIO_ADMIN_PASSWORD` 从 env 文件删掉并 `systemctl restart`。

### 6.4 反向代理

与 Docker 版完全相同：Caddy / Nginx 反代到 `127.0.0.1:4839`，SSE 要关缓冲，预览域加鉴权（见第 7 节）。**不要**把 4839 / 5388 直接暴露到公网。

### 6.5 升级

```bash
# 先备份站点与账号库
sudo npm i -g vitepress-studio@0.6.1
sudo systemctl restart vitepress-studio
journalctl -u vitepress-studio -n 50 --no-pager
```

数据库启动时按 `PRAGMA user_version` 做只增不删的迁移，与 Docker 版一致。

### 6.6 什么时候还是用 Docker

- 服务器上没装 Node，或不想装 python3/make/g++ 编译 `better-sqlite3`；
- 一台机器要跑多个服务、需要环境隔离；
- 需要固定运行时与可复现构建、健康检查、自动重启。

否则 npx / 全局安装 + systemd 完全够用，功能没有差别。

---

## 7. Caddy（HTTPS + SSE + 预览鉴权）

```bash
sudo cp Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile   # 改域名 / 邮箱
sudo systemctl reload caddy
```

关键点：

- Studio 的 SSE 接口需要 `flush_interval -1`，否则页面状态不会实时刷新。
- 预览站点本身没有登录页，用 `forward_auth` 调 Studio 的 `/api/auth/verify`。
- `forward_auth` 发出的 Host 是预览域名，所以必须把预览域名加入 `VP_STUDIO_ALLOWED_HOSTS`。
- Cookie 是 `HttpOnly + SameSite=Strict`；`VP_STUDIO_PUBLIC_URL` 是 `https://` 时会自动加 `Secure`。

Nginx 等价要点：

```nginx
location /api/events {
    proxy_pass http://127.0.0.1:4839;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
}
location / {
    proxy_pass http://127.0.0.1:4839;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

预览域名的鉴权建议用 `auth_request /_studio_verify;` 转发到 Studio 的 `/api/auth/verify`，并透传 Cookie。

---

## 8. 首次登录与账号

1. 打开 `https://studio.example.com`。
2. 用 `VP_STUDIO_ADMIN_USER` / `VP_STUDIO_ADMIN_PASSWORD` 登录。
3. 左侧「系统 → 账号管理」→ 新建编辑账号。
4. 编辑账号可以：内容、栏目、媒体、构建发布、诊断修复、预览。
5. 编辑**不能**：站点配置（栏目中文名 / 自动列表除外）、导航/主题/功能扩展、部署配置、备份恢复、账号管理、初始化向导。

角色矩阵的代码在 `src/shared/auth.ts`，服务端强制校验，前端只负责隐藏入口。

---

## 9. 备份与恢复

需要备份两处：

| 路径 | 内容 |
| --- | --- |
| `data/studio.db` | 账号、会话、审计 |
| `site/.vitepress/.studio/backup/` | Studio 写入前的文件备份 |
| `site/` | 站点源码（建议同时放 Git 远端） |

> 不用 Docker 时账号库默认在 `site/.vitepress/.studio/studio.db`（或 `--data-dir` 指定的目录），把上表的 `data/` 换成对应路径即可。

SQLite 推荐用 `VACUUM INTO` 做一致性备份：

```bash
docker compose exec studio node -e "
const Database=require('better-sqlite3');
const db=new Database('/data/studio.db');
db.exec(\"VACUUM INTO '/data/studio-backup.db'\");
db.close();
"
cp data/studio-backup.db /path/to/backup/
```

或者停服后直接复制 `data/studio.db`（同时复制 `studio.db-wal` / `studio.db-shm`）。

恢复：停容器 → 覆盖 `studio.db` → 启动。站点文件回滚走后台「备份管理」，会先自动备份当前状态。

---

## 10. 升级

```bash
cd /opt/vitepress-studio
docker compose build --pull
docker compose up -d
docker compose logs -f studio
```

升级前先备份 `data/` 与 `site/`。数据库启动时会按 `PRAGMA user_version` 做只增不删的迁移。

> 不用 Docker 的升级步骤见 6.5（`npm i -g` 新版本 + `systemctl restart`）。

---

## 11. 常见问题

### 403 非法 Host

`VP_STUDIO_PUBLIC_URL` 的域名与浏览器地址不一致，或用了额外域名但没加 `VP_STUDIO_ALLOWED_HOSTS`。

### 403 缺少 CSRF 校验头

服务端模式要求所有写请求带 `X-Requested-With: vp-studio`。浏览器后台会自动带；用 curl 测试时要手动加：

```bash
curl -X POST https://studio.example.com/api/auth/login \
  -H 'Content-Type: application/json' \
  -H 'X-Requested-With: vp-studio' \
  -d '{"username":"admin","password":"..."}'
```

### 登录成功但刷新又退出

- 检查 `VP_STUDIO_PUBLIC_URL` 是否为 `https://`：是则 Cookie 带 `Secure`，必须通过 HTTPS 访问。
- 检查反向代理是否改写了 Host。
- 检查服务器时间是否准确（会话按 ISO 时间判断过期）。

### 预览打不开 / 打开的是 127.0.0.1

设置 `VP_STUDIO_PREVIEW_PUBLIC_URL=https://preview.example.com`，并让 Caddy 反代到 `127.0.0.1:5388`。

### 容器启动报 `better-sqlite3` 编译失败

镜像已经装了 `python3 make g++` 并在安装后清理。若自定义基础镜像，保留这几个构建依赖，或改用 `node:22-bookworm`（非 slim）。

### 端口被占用 / 另一个实例

`<数据目录>/studio.lock` 是单实例锁（Docker 为 `data/studio.lock`，非 Docker 默认在 `site/.vitepress/.studio/studio.lock`）。确认旧进程已退出后删除该文件再启动。

### 忘记管理员密码

用一次性脚本直接改 SQLite 里的密码哈希（不会丢账号与审计）：

```bash
cd /opt/vitepress-studio
docker compose exec \
  -e VP_STUDIO_TARGET_USER=admin \
  -e VP_STUDIO_NEW_PASSWORD='新的至少6位密码' \
  studio node --input-type=module -e "
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
const N=32768,r=8,p=1,keylen=64;
const salt=crypto.randomBytes(16);
const derived=await new Promise((res,rej)=>crypto.scrypt(process.env.VP_STUDIO_NEW_PASSWORD,salt,keylen,{N,r,p,maxmem:64*1024*1024},(e,d)=>e?rej(e):res(d)));
const stored=['scrypt',N,r,p,salt.toString('base64'),derived.toString('base64')].join('\$');
const db=new Database('/data/studio.db');
const user=db.prepare('SELECT id FROM users WHERE username=?').get(process.env.VP_STUDIO_TARGET_USER);
if(!user){ console.error('用户不存在'); process.exit(1); }
db.prepare('UPDATE users SET password_hash=?, updated_at=? WHERE id=?').run(stored,new Date().toISOString(),user.id);
db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
db.close();
console.log('已重置密码，旧会话全部失效');
"
```

更稳的做法是平时保留至少两个管理员账号。

> 不用 Docker 时：把 `docker compose exec ... studio node ...` 换成直接在服务器上以运行用户执行 `node`（例如 `sudo -u vpstudio node --input-type=module -e "..."`），并把脚本里的 `/data/studio.db` 改成实际数据目录（默认 `site/.vitepress/.studio/studio.db`）。

---

## 12. 安全清单

- [ ] 只暴露 80/443，`4839` / `5388` 仅绑定 `127.0.0.1`
- [ ] `VP_STUDIO_PUBLIC_URL` 使用 HTTPS
- [ ] 首个管理员密码 ≥ 6 位，且不与其他服务复用
- [ ] 首次登录后从 `.env` 删除 `VP_STUDIO_ADMIN_PASSWORD`
- [ ] 编辑账号不使用管理员角色
- [ ] `data/` 目录 0700、`studio.db` 0600，且不进 Git
- [ ] 定期备份 `data/studio.db` 与 `site/`
- [ ] 不给同一个 `data/` 起多个副本
- [ ] 预览域名有 `forward_auth` / Basic Auth，不直接暴露 `5388`
