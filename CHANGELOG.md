# dev-bridge-mcp Changelog

All notable changes to `dev-bridge-mcp` are documented in this file.

## [Unreleased]

## [1.2.0] - 2026-12-17

### Added
- 收编为 `agent-toolkit/mcps/dev-bridge-mcp/` 独立 MCP 模块。
- `planner` 模块升级多项目路径哈希命名空间隔离（`~/.dev-bridge-mcp/plans/<folder>-<8-char-sha256>/`）、同名防覆写保护、`cwd` 作用域列表过滤与跨项目歧义拦截。
- 8 大模块共 34 个全量 `destructiveHint: false` 工具：`planner`（Superpowers + Beads DAG）、`git`、`runner`、`process`、`ssh`、`http`、`db`、`docker`。
- 支持 `~/.dev-bridge-mcp/config.json` 配置热加载、`env:` / macOS `keychain:` 凭证注入与输出脱敏、`audit.jsonl` 全量审计。
