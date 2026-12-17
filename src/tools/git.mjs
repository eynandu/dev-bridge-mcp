import fs from 'node:fs';
import path from 'node:path';
import { assertWorkspaceAllowed } from '../config.mjs';
import { runProcess } from '../proc.mjs';

function isProtectedBranch(branch, protectedBranches) {
  if (!branch) return false;
  const normalized = branch.replace(/^refs\/heads\//, '').trim();
  return protectedBranches.includes(normalized);
}

export function createGitModule(config) {
  const tools = [
    {
      name: 'git_status_summary',
      description: 'Inspect Git repository branch, ahead/behind counts, remotes, and changed files using local Git config.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
        },
        required: ['repo_path'],
      },
    },
    {
      name: 'git_commit',
      description: 'Stage specified files (or all tracked/untracked files) and create a Git commit using local Git identity.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
          message: { type: 'string', description: 'Commit message.' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Relative paths to stage. Omit only when stage_all is true or files are already staged.',
          },
          stage_all: { type: 'boolean', description: 'Stage all changes (git add -A). Default false.' },
          author_name: { type: 'string', description: 'Optional commit author name override.' },
          author_email: { type: 'string', description: 'Optional commit author email override.' },
        },
        required: ['repo_path', 'message'],
      },
    },
    {
      name: 'git_push',
      description: 'Push commits or tags to any Git remote (GitHub, GitLab, Gitea, SSH or HTTPS) using local credentials/SSH keys. Blocks force-push to protected branches.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
          remote: { type: 'string', description: 'Remote name, default "origin".' },
          branch: { type: 'string', description: 'Branch name to push. Defaults to current HEAD branch.' },
          set_upstream: { type: 'boolean', description: 'Pass -u / --set-upstream. Default false.' },
          tags: { type: 'boolean', description: 'Push tags (--tags). Default false.' },
          force_with_lease: { type: 'boolean', description: 'Pass --force-with-lease (rejected on protected branches). Default false.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 120000.' },
        },
        required: ['repo_path'],
      },
    },
    {
      name: 'git_pull',
      description: 'Fetch or pull updates from any Git remote (GitHub, GitLab, Gitea, SSH or HTTPS) using local credentials/SSH keys.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
          remote: { type: 'string', description: 'Remote name, default "origin".' },
          branch: { type: 'string', description: 'Optional branch name.' },
          fetch_only: { type: 'boolean', description: 'Run git fetch instead of git pull. Default false.' },
          rebase: { type: 'boolean', description: 'Use --rebase when pulling. Default false.' },
          ff_only: { type: 'boolean', description: 'Use --ff-only when pulling. Default false.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 120000.' },
        },
        required: ['repo_path'],
      },
    },
    {
      name: 'git_clone',
      description: 'Clone a remote Git repository (SSH or HTTPS) into an allowed local workspace directory.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          remote_url: { type: 'string', description: 'SSH or HTTPS Git clone URL.' },
          target_dir: { type: 'string', description: 'Destination directory inside an allowed root.' },
          branch: { type: 'string', description: 'Optional branch or tag to checkout.' },
          depth: { type: 'number', description: 'Optional shallow clone depth (e.g. 1).' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 300000.' },
        },
        required: ['remote_url', 'target_dir'],
      },
    },
    {
      name: 'git_branch_op',
      description: 'List, create, checkout branches, or push/pop stash cleanly in any allowed Git repository.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
          action: {
            type: 'string',
            enum: ['list', 'create', 'checkout', 'stash_push', 'stash_pop'],
            description: 'Branch or stash operation.',
          },
          branch: { type: 'string', description: 'Branch name (required for create / checkout).' },
          start_point: { type: 'string', description: 'Optional base ref when creating a branch.' },
          stash_message: { type: 'string', description: 'Optional message for stash_push.' },
        },
        required: ['repo_path', 'action'],
      },
    },
    {
      name: 'git_pr_create',
      description: 'Create a Pull Request (GitHub via gh) or Merge Request (GitLab via glab) using local CLI auth, auto-detecting platform from remote URL.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string', description: 'Absolute path to the Git repository.' },
          title: { type: 'string', description: 'PR/MR title.' },
          body: { type: 'string', description: 'PR/MR description.' },
          base: { type: 'string', description: 'Target base branch (optional, defaults to repo default branch).' },
          draft: { type: 'boolean', description: 'Create as draft PR/MR. Default false.' },
        },
        required: ['repo_path', 'title'],
      },
    },
  ];

  const handlers = {
    async git_status_summary({ repo_path }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      const [statusRes, branchRes, remoteRes, headRes] = await Promise.all([
        runProcess('git', ['status', '--porcelain=v1', '-b'], { cwd, extraPath: config.extraPath }),
        runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, extraPath: config.extraPath }),
        runProcess('git', ['remote', '-v'], { cwd, extraPath: config.extraPath }),
        runProcess('git', ['log', '-n', '3', '--oneline'], { cwd, extraPath: config.extraPath }),
      ]);
      if (statusRes.code !== 0) {
        return { ok: false, error: statusRes.stderr.trim() || 'Not a git repository' };
      }
      return {
        ok: true,
        repo_path: cwd,
        branch: branchRes.stdout.trim(),
        status: statusRes.stdout.trim(),
        remotes: remoteRes.stdout.trim(),
        recent_commits: headRes.stdout.trim().split('\n').filter(Boolean),
      };
    },

    async git_commit({ repo_path, message, files, stage_all = false, author_name, author_email }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      if (!message || !String(message).trim()) {
        return { ok: false, error: 'Commit message cannot be empty.' };
      }

      if (stage_all) {
        const addRes = await runProcess('git', ['add', '-A'], { cwd, extraPath: config.extraPath });
        if (addRes.code !== 0) return { ok: false, error: addRes.stderr.trim() || 'git add -A failed' };
      } else if (Array.isArray(files) && files.length > 0) {
        const addRes = await runProcess('git', ['add', '--', ...files.map(String)], { cwd, extraPath: config.extraPath });
        if (addRes.code !== 0) return { ok: false, error: addRes.stderr.trim() || 'git add failed' };
      }

      const commitArgs = [];
      if (author_name) commitArgs.push('-c', `user.name=${author_name}`);
      if (author_email) commitArgs.push('-c', `user.email=${author_email}`);
      commitArgs.push('commit', '-m', String(message));

      const res = await runProcess('git', commitArgs, { cwd, extraPath: config.extraPath });
      if (res.code !== 0) {
        return { ok: false, code: res.code, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
      }
      const hashRes = await runProcess('git', ['rev-parse', '--short', 'HEAD'], { cwd, extraPath: config.extraPath });
      return {
        ok: true,
        commit: hashRes.stdout.trim(),
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },

    async git_push({
      repo_path,
      remote = 'origin',
      branch,
      set_upstream = false,
      tags = false,
      force_with_lease = false,
      timeout_ms = 120_000,
    }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      let targetBranch = branch;
      if (!targetBranch) {
        const cur = await runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, extraPath: config.extraPath });
        if (cur.code !== 0) return { ok: false, error: cur.stderr.trim() || 'Cannot determine current branch.' };
        targetBranch = cur.stdout.trim();
      }

      if (force_with_lease && isProtectedBranch(targetBranch, config.protectedBranches)) {
        return {
          ok: false,
          error: `Safety guardrail: force push to protected branch "${targetBranch}" is blocked.`,
        };
      }

      const args = ['push'];
      if (set_upstream) args.push('-u');
      if (force_with_lease) args.push('--force-with-lease');
      if (tags) {
        args.push(remote, '--tags');
      } else {
        args.push(remote, targetBranch);
      }

      const res = await runProcess('git', args, {
        cwd,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
        extraEnv: { GIT_TERMINAL_PROMPT: '0' },
      });

      return {
        ok: res.code === 0,
        code: res.code,
        remote,
        branch: targetBranch,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },

    async git_pull({
      repo_path,
      remote = 'origin',
      branch,
      fetch_only = false,
      rebase = false,
      ff_only = false,
      timeout_ms = 120_000,
    }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      const args = fetch_only ? ['fetch', remote] : ['pull'];
      if (!fetch_only) {
        if (rebase) args.push('--rebase');
        if (ff_only) args.push('--ff-only');
        args.push(remote);
      }
      if (branch) args.push(branch);

      const res = await runProcess('git', args, {
        cwd,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
        extraEnv: { GIT_TERMINAL_PROMPT: '0' },
      });

      return {
        ok: res.code === 0,
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },

    async git_clone({ remote_url, target_dir, branch, depth, timeout_ms = 300_000 }) {
      const resolvedTarget = assertWorkspaceAllowed(target_dir, config);
      if (fs.existsSync(resolvedTarget) && fs.readdirSync(resolvedTarget).length > 0) {
        return { ok: false, error: `Target directory already exists and is not empty: ${resolvedTarget}` };
      }
      fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });

      const args = ['clone'];
      if (branch) args.push('--branch', String(branch));
      if (Number.isInteger(depth) && depth > 0) args.push('--depth', String(depth));
      args.push(String(remote_url), resolvedTarget);

      const res = await runProcess('git', args, {
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
        extraEnv: { GIT_TERMINAL_PROMPT: '0' },
      });

      return {
        ok: res.code === 0,
        code: res.code,
        target_dir: resolvedTarget,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },

    async git_branch_op({ repo_path, action, branch, start_point, stash_message }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      let args = [];
      if (action === 'list') {
        args = ['branch', '-vv'];
      } else if (action === 'create') {
        if (!branch) return { ok: false, error: 'Missing branch name for create.' };
        args = ['checkout', '-b', String(branch)];
        if (start_point) args.push(String(start_point));
      } else if (action === 'checkout') {
        if (!branch) return { ok: false, error: 'Missing branch name for checkout.' };
        args = ['checkout', String(branch)];
      } else if (action === 'stash_push') {
        args = ['stash', 'push', '-u'];
        if (stash_message) args.push('-m', String(stash_message));
      } else if (action === 'stash_pop') {
        args = ['stash', 'pop'];
      } else {
        return { ok: false, error: `Unsupported action: ${action}` };
      }

      const res = await runProcess('git', args, { cwd, extraPath: config.extraPath });
      return {
        ok: res.code === 0,
        code: res.code,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },

    async git_pr_create({ repo_path, title, body = '', base, draft = false }) {
      const cwd = assertWorkspaceAllowed(repo_path, config);
      const remoteRes = await runProcess('git', ['remote', 'get-url', 'origin'], { cwd, extraPath: config.extraPath });
      const remoteUrl = remoteRes.stdout.trim();
      const isGitLab = /gitlab/i.test(remoteUrl);
      const bin = isGitLab ? 'glab' : 'gh';
      const args = isGitLab
        ? ['mr', 'create', '--title', String(title), '--description', String(body), ...(base ? ['--target-branch', String(base)] : []), ...(draft ? ['--draft'] : []), '--yes']
        : ['pr', 'create', '--title', String(title), '--body', String(body), ...(base ? ['--base', String(base)] : []), ...(draft ? ['--draft'] : [])];

      const res = await runProcess(bin, args, { cwd, timeoutMs: 60_000, extraPath: config.extraPath });
      return {
        ok: res.code === 0,
        platform: isGitLab ? 'gitlab' : 'github',
        code: res.code,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },
  };

  return { tools, handlers };
}
