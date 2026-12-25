# Contributing to `dev-bridge-mcp`

Thank you for your interest in contributing! `dev-bridge-mcp` is designed to stay **zero-dependency, cross-platform (macOS / Windows 11 / Linux), and security-first**.

## Core Principles

1. **Zero external npm dependencies**: Use Node.js 18+ built-in modules (`node:fs`, `node:http`, `node:crypto`, `node:child_process`, etc.) only.
2. **Cross-platform parity**: Any new feature or fix must work on macOS, Windows 11, and Linux (watch out for `path.sep`, `.cmd`/`.exe` launching, and process tree cleanup).
3. **Non-destructive by default**: All tools declare `destructiveHint: false` and respect the five guardrails in [`SECURITY.md`](./SECURITY.md).
4. **No personal paths or secrets**: Keep tests and docs generic (`demo`, `<your-domain>`, temp directories).

## Local Development

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

## Pull Request Checklist

- [ ] `npm test` passes with zero failures and zero leaked child processes.
- [ ] New behavior is covered by a unit test in `test/dev-bridge.test.mjs`.
- [ ] `README.md` / `README.zh-CN.md` or `docs/` updated if CLI flags or tools changed.
- [ ] No external dependencies added to `package.json`.
