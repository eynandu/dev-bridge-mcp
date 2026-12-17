# dev-bridge-mcp Changelog

All notable changes to `dev-bridge-mcp` are documented in this file.

## [Unreleased]

## [1.3.0] - 2026-12-17

### Added
- 新增 `skills` 只读模块（`skills_list`、`skills_read`、`skills_read_resource`），支持从 `~/.agents/skills`（或 `--skills-dir` / `DEV_BRIDGE_SKILLS_DIR`）按需加载全局 Agent Skills 与附属资源文件，内置路径穿越与软链逃逸拦截。
- `env_doctor` 新增 `gh` CLI 与 `skills_dir` 可用性检测。
- `README.md` 新增完整的 Gemini App 自定义 MCP 配置与免弹窗权限设置教程。

## [1.2.0] - 2026-12-17

### Added
- 收编为 `agent-toolkit/mcps/dev-bridge-mcp/` 独立 MCP 模块。
- `planner` 模块升级多项目路径哈希命名空间隔离（`~/.dev-bridge-mcp/plans/<folder>-<8-char-sha256>/`）、同名防覆写保护、`cwd` 作用域列表过滤与跨项目歧义拦截。
- 8 大模块共 34 个全量 `destructiveHint: false` 工具：`planner`（Superpowers + Beads DAG）、`git`、`runner`、`process`、`ssh`、`http`、`db`、`docker`。
- 支持 `~/.dev-bridge-mcp/config.json` 配置热加载、`env:` / macOS `keychain:` 凭证注入与输出脱敏、`audit.jsonl` 全量审计。
