# cc-switch-light 实施计划

**Summary**
基于 [farion1231/cc-switch](https://github.com/farion1231/cc-switch) 的 MIT 代码 fork 瘦身，产品名锁定为 `cc-switch-light`。第一版只面向 Claude Code CLI 与 Codex CLI，核心能力是 provider profile、profile 隔离本地代理、并行 launcher、MCP/Skills 统一管理。保留 Tauri 2 + React/Vite + Rust 基础，删除 Gemini/OpenCode/OpenClaw/Hermes、云同步、会话管理、用量大盘等重功能。

**Public Interfaces / Types**
先落地 `shared_schema.json` 作为跨 agent 契约，包含这些稳定结构：
- `AppId`: `"claude" | "codex"`
- `ProviderProfile`: provider 名称、app、协议类型、base URL、默认模型、模型映射、secret ref、额外 headers、启用状态
- `LaunchProfile`: profile 名称、app、providerProfileId、launcher 名称、MCP/Skills 启用列表、代理模式
- `ExtensionRegistry`: MCP server 与 skill 的统一仓库记录，按 `app + launchProfile` 启用
- `ProxyRoute`: `app/profile/provider/model` 路由关系，默认监听 `127.0.0.1:15721`

**Key Changes**
- 重命名工程：`package.json`、`Cargo.toml`、`tauri.conf.json`、bundle identifier、deep link scheme、配置目录统一改为 `cc-switch-light` / `~/.cc-switch-light`；保留上游 MIT license 与 attribution。
- 后端瘦身：保留并收敛上游 provider、Codex config、Claude config、MCP、Skills、proxy 相关模块；移除用量统计聚合、WebDAV、session manager、Claude Desktop、Gemini/OpenCode/OpenClaw/Hermes 等路径。
- Secret 存储：API key 不进入 SQLite/config 明文；配置只保存 secret ref，实际密钥走 OS keychain，另支持 `${ENV_VAR}` 引用。
- Launcher 模型：生成 `~/.cc-switch-light/bin/<launcher>`，例如 `claude-kimi`、`codex-openai`。launcher 不改全局 `~/.claude` 或 `~/.codex`，而是传入 profile 专属代理 URL、MCP 配置和 Skills/plugin 目录。
- Claude Code 启动：使用本机 CLI 支持的 `--mcp-config`、`--strict-mcp-config`、`--plugin-dir`、`--settings`，并通过 wrapper 注入 profile 专属代理环境。
- Codex 启动：使用本机 CLI 支持的 `CODEX_HOME` / `--profile-v2` / `-c key=value` 组合，生成 profile 专属 config layer 与 MCP 配置。
- 本地代理：URL 路径携带 app/profile，例如 `/claude/<profile>`、`/codex/<profile>`，避免依赖全局 active provider；每个并行 CLI 会话天然路由到自己的 provider。
- 前端重做轻量 UI：首页就是 profile 列表、启动按钮、代理状态、MCP/Skills 启用矩阵；不做营销页，不保留上游复杂多 app 切换器。
- 配置写入策略：默认只写 `~/.cc-switch-light`；只有用户显式点击“同步到全局配置”时才写 `~/.claude` 或 `~/.codex`，写前 diff、备份、merge，不全量覆盖。

**Implementation DAG**
执行时按 AGENTS 约束拆分 worktree：
- `contract`: 在主分支先提交 `shared_schema.json`
- `backend`: Rust 数据层、keychain、launcher、profile proxy、Claude/Codex 配置生成
- `frontend`: 轻量 React UI、profile 管理、MCP/Skills 启用矩阵、状态面板
- `tester`: 集成测试、launcher smoke、浏览器/Tauri 验证  
并发上限 4，Subagent 不修改契约文件。

**Test Plan**
- Rust unit tests：schema 解析、provider profile CRUD、keychain mock、launcher 脚本生成、全局配置 merge/backup、MCP JSON/TOML 转换、proxy profile 路由。
- Proxy tests：两个 profile 同时请求时路由到不同 upstream；模型映射正确；错误只影响当前 profile。
- Frontend tests：新增 provider、创建 launcher、启用 MCP/Skill、启动/停止 proxy、同步前 diff 展示。
- Smoke tests：`claude --help`、`codex --help` 能被探测；生成 launcher dry-run 不修改 `~/.claude/settings.json` 和 `~/.codex/config.toml`。
- Verification：运行 `pnpm typecheck`、`pnpm test:unit`、`cargo test`，并用浏览器实际打开 Vite/Tauri 页面检查 UI 无遮挡、核心流程可操作。

**Assumptions**
- 第一版 macOS 做完整人工验收，Windows/Linux 保留上游路径抽象和单元测试覆盖，打包验证可后置。
- 不支持第一版官方多 OAuth 账号复制；先支持 API key / env var / provider proxy 模式。
- 不做云同步、价格统计、会话浏览、远程 SSH 管理、Claude Desktop。
- 本地只有 `feature.md`，正式执行时先把当前目录初始化为上游 fork 工作区，再保留该文件作为本地需求参考。
