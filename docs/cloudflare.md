# Cloudflare GitHub 自动部署

本仓库支持将小手机和作品仓库 API 部署到同一个 Cloudflare Worker。
作品、附件、点赞和举报保存于 SQLite Durable Object；不部署光遇或 QQ 音乐后端。

1. 在 Cloudflare Workers & Pages 创建应用，选择 GitHub 的本仓库。
2. 项目名：`miowatery`；构建命令：`npm run build`；部署命令：`npx wrangler deploy`。
3. 部署后，在 Worker 设置中添加加密变量 `IP_SALT`（随机长字符串，必填）和 `ADMIN_KEY`（管理密钥，可选）。
4. 打开 Worker 地址使用小手机，仓库默认连接本站；`/api/health` 为健康检查，`/admin` 为管理页面。
5. 推送到生产分支将自动构建部署。请保留 Durable Object 绑定及迁移历史，以保留已上传作品。

聊天和 API Key 仍保存在用户浏览器。作品仓库是新建的独立仓库，不会迁移作者服务器的内容。
已有浏览器若手动配置过仓库地址，可在「仓库 → 更多 → 仓库服务器地址」清空恢复默认。

本地验证：`npm ci`、`npm run build`，在未提交的 `.dev.vars` 中设置
`IP_SALT=local-test-salt` 和 `ADMIN_KEY=local-test-admin`，运行 `npx wrangler dev`，另一个终端运行 `npm test`。
生产检查需要显式设置 `TEST_URL` 和 `TEST_ADMIN_KEY`，检查会创建并删除自己的测试作品。
