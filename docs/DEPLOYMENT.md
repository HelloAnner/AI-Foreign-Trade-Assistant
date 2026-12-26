# TradePilot 生产环境部署与私有化交付运维手册

本文档面向两类场景：**① 团队自有节点公网 HTTPS 上线**，以及 **② 外贸客户私有化单机一键交付**（全程 $< 10$ 分钟，零 Redis / 零 PostgreSQL / 零 Playwright 运维负担）。

---

## 1. 架构与资源规格

| 组件 | 镜像 / 引擎 | 内存限额 | 职责 |
|---|---|---:|---|
| `tradepilot-app` | `node:22-alpine` + `tini` (Next.js 15 Standalone + 6×Pi Agent) | `1024 MB`（V8 堆上限 `512 MB`，常驻 `< 220 MB`） | 全栈 Web UI、API、SSE 实时流、文件工作区数据库（`data/`）与 AES-256-GCM 凭证金库 |
| `tradepilot-backup` | `alpine:3.20` + `crond` | `128 MB` | 每 6 小时自动打包校验 `data/`（`.tar.gz` + `.sha256`），按 `FTA_BACKUP_RETENTION_DAYS=14` 滚动清理，写入 `data/_meta/last-backup.json` |
| `tradepilot-caddy` *(可选 `--profile caddy`)* | `caddy:2.9-alpine` | `128 MB` | 客户自定义域名自动申请/续期 Let's Encrypt HTTPS 证书、HSTS、SSE 零缓冲反代、20 MB 日志自动轮转 |

**最低宿主机要求**：2 vCPU · 2 GB RAM · 20 GB 磁盘 · Docker Engine 24+ & Docker Compose v2。

---

## 2. 一键初始化与上线

### 场景 A：自定义公网域名（客户私有 VPS 交付推荐）

1. 将域名（如 `trade.yourcompany.com`）的 `A` 记录解析到服务器公网 IP，并放行 `80/443` 端口。
2. 初始化高强度生产密钥（自动生成 256-bit `FTA_MASTER_KEY`、`FTA_JWT_SECRET` 与 20 位随机管理员口令，`chmod 600 .env`）：
   ```bash
   ./deploy.sh init --domain trade.yourcompany.com --email ops@yourcompany.com
   ```
3. 构建并拉起全栈（含 Caddy 自动 HTTPS 与定时备份）：
   ```bash
   ./deploy.sh up --with-caddy
   ```
4. 验证健康状态、内存与安全策略：
   ```bash
   ./deploy.sh health
   ```

### 场景 B：零公网 IP / Mac mini / 家庭服务器（Tailscale Funnel 公网 HTTPS）

1. 初始化生产环境变量：
   ```bash
   ./deploy.sh init --domain mac-mini-1002.tail2eda7.ts.net
   ```
2. 启动应用与定时备份容器（绑定本机 `127.0.0.1:3180`）：
   ```bash
   ./deploy.sh up
   ```
3. 一键开启公网 HTTPS Funnel（自动签发 Let's Encrypt 证书，公网手机与电脑免 VPN 直连）：
   ```bash
   ./deploy.sh funnel 443
   ```

---

## 3. 安全与凭证加密基线

- **全站强鉴权（`FTA_REQUIRE_AUTH=true`）**：Edge Middleware 强制校验 `HttpOnly + Secure + SameSite=Lax` HS256 JWT 会话；未登录访问任意页面自动跳转 `/login`，访问任意 `/api/*` 返回 `401`。
- **展会扫码最小权限（`FTA_REQUIRE_BOOTH_AUTH=true`）**：现场扫码 H5 仅持有单场展会可随时吊销的 `booth_qr` JWT，无法越权访问管理后台接口。
- **AES-256-GCM 凭证金库**：页面 10（Provider Hub）配置的全部 LLM Key、搜索 Key、SMTP/IMAP 授权码与飞书 Webhook 均使用 `FTA_MASTER_KEY` 派生密钥加密落盘于 `data/config/secrets.enc.json`，磁盘零明文。
- **修改管理员口令**：修改 `.env` 中的 `FTA_ADMIN_PASSWORD`，临时设置 `FTA_SYNC_ADMIN_PASSWORD=true`，执行 `./deploy.sh restart`，确认新口令可登录后改回 `false`。

---

## 4. 备份、恢复与日志轮转

- **手动触发即时备份**：
  ```bash
  ./deploy.sh backup
  ```
  产物位于 `./backups/tradepilot-data-<UTC>.tar.gz` 及 `.sha256` 校验文件，同时更新 `/api/health` 中的 `backup` 字段。
- **灾难恢复（自动先校验 SHA-256 并留存恢复前快照）**：
  ```bash
  ./deploy.sh restore ./backups/tradepilot-data-20261227T000000Z.tar.gz
  ```
- **日志轮转**：
  - 容器标准输出已在 `docker-compose.yml` 配置 `json-file` 轮转（单文件上限 `20m` × 5 份并压缩）。
  - Caddy 访问日志内置 `roll_size 20mb` × 5 份；Linux 宿主机额外提供 `deploy/logrotate.conf`（可拷贝至 `/etc/logrotate.d/tradepilot`）。

---

## 5. 压测与稳定性核验

内置压测脚本支持对公网 HTTPS 地址发起持续并发混合流量（看板 / 客户库 / 拓客 / 展会视觉护栏 / 雷达 / 发信收件箱）并实时采样容器 RSS、PID 与僵尸进程数：

```bash
# 快速验收（3 分钟）
npx tsx scripts/soak-stress-test.ts \
  --base-url https://mac-mini-1002.tail2eda7.ts.net \
  --password "$FTA_ADMIN_PASSWORD" \
  --duration-sec 180 --concurrency 4

# 4 小时标准长稳压测
npx tsx scripts/soak-stress-test.ts \
  --base-url https://mac-mini-1002.tail2eda7.ts.net \
  --password "$FTA_ADMIN_PASSWORD" \
  --hours 4 --concurrency 4 --sample-every-sec 60 \
  --out-json logs/soak-4h-report.json
```
