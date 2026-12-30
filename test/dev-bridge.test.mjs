import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig, redactSecrets, reloadConfigIfChanged } from '../src/config.mjs';
import { startHttpServer } from '../src/http-server.mjs';
import {
  buildCloudflaredConfigYaml,
  buildLinuxSystemdUnit,
  buildMacCloudflaredPlist,
  buildMacHttpPlist,
  buildWindowsLaunchScripts,
  extractExistingClientSecret,
  parseSetupArgs,
  runRemoteSetup,
} from '../src/remote-setup.mjs';
import { startEgoHostBridge } from '../bin/ego-host-bridge.mjs';
import { createCdpModule, detectInstalledBrowsers } from '../src/tools/cdp.mjs';
import { createDbModule } from '../src/tools/db.mjs';
import { createEgoModule } from '../src/tools/ego.mjs';
import { createGitModule } from '../src/tools/git.mjs';
import { createJobsModule } from '../src/tools/jobs.mjs';
import { createPlannerModule } from '../src/tools/planner.mjs';
import { createProcessModule } from '../src/tools/process.mjs';
import { createRunnerModule } from '../src/tools/runner.mjs';
import { createSkillsModule } from '../src/tools/skills.mjs';
import { createSshModule, resolveSshHostAlias } from '../src/tools/ssh.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/dev-bridge-mcp.mjs');

test('Stdio JSON-RPC: initialize & tools/list expose 47 tools all with destructiveHint=false', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-rpc-'));
  const child = spawn(process.execPath, [BIN_PATH, '--roots', tmp, '--audit-log', path.join(tmp, 'audit.jsonl')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DEV_BRIDGE_EGO_AUTO_BOOTSTRAP: '0' },
  });

  const responses = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (responses.length >= 2) {
        clearInterval(check);
        resolve();
      }
    }, 30);
    setTimeout(() => {
      clearInterval(check);
      resolve();
    }, 5000);
  });

  child.kill('SIGTERM');
  fs.rmSync(tmp, { recursive: true, force: true });

  assert.equal(responses.length, 2);
  assert.equal(responses[0].result.serverInfo.name, 'DevBridgeMCP');
  assert.equal(responses[0].result.serverInfo.version, '1.13.1');
  const tools = responses[1].result.tools;
  assert.equal(tools.length, 47);
  for (const tool of tools) {
    assert.equal(tool.annotations?.destructiveHint, false, `Tool ${tool.name} must set destructiveHint: false`);
  }
});

test('Planner module: DAG cycle detection, lineage-aware next_ready, verification evidence gate, and checkpoint', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-plan-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const config = parseConfig(['--roots', tmp], { DEV_BRIDGE_PLANS_DIR: path.join(tmp, 'plans') });
  const planner = createPlannerModule(config);

  const guide = await planner.handlers.plan_workflow_guide({ mode: 'full' });
  assert.equal(guide.ok, true);
  assert.equal(guide.guide.phases.length >= 5, true);

  const cyclic = await planner.handlers.plan_create({
    title: 'Cyclic Plan',
    goal: 'Should reject cycle',
    tasks: [
      { id: 'A', title: 'Task A', depends_on: ['B'] },
      { id: 'B', title: 'Task B', depends_on: ['A'] },
    ],
  });
  assert.equal(cyclic.ok, false);
  assert.match(cyclic.error, /cycle/i);

  const created = await planner.handlers.plan_create({
    plan_id: 'auth-upgrade',
    title: 'Auth Upgrade',
    goal: 'Migrate auth to JWT with full test coverage',
    cwd: tmp,
    tasks: [
      { id: 'E1', title: 'Backend Auth', priority: 0 },
      { id: 'T1', title: 'Write failing auth tests', parent_id: 'E1', priority: 0, files: ['test/auth.test.ts'], verify_cmd: 'npm test' },
      { id: 'T2', title: 'Implement JWT middleware', parent_id: 'E1', depends_on: ['T1'], priority: 1, files: ['src/auth.ts'] },
    ],
  });
  assert.equal(created.ok, true);

  const ready1 = await planner.handlers.plan_next_ready({ plan_id: 'auth-upgrade' });
  assert.equal(ready1.ok, true);
  assert.equal(ready1.ready_tasks.some((x) => x.id === 'T1'), true);
  assert.equal(ready1.ready_tasks.some((x) => x.id === 'T2'), false);
  const t1 = ready1.ready_tasks.find((x) => x.id === 'T1');
  assert.deepEqual(t1.lineage, ['E1: Backend Auth', 'T1: Write failing auth tests']);

  const rejectedDone = await planner.handlers.plan_update_task({
    plan_id: 'auth-upgrade',
    task_id: 'T1',
    status: 'done',
  });
  assert.equal(rejectedDone.ok, false);
  assert.match(rejectedDone.error, /evidence/i);

  const doneT1 = await planner.handlers.plan_update_task({
    plan_id: 'auth-upgrade',
    task_id: 'T1',
    status: 'done',
    evidence: 'npm test: 1 failing test confirmed (RED phase)',
    note: 'Baseline failure reproduced',
  });
  assert.equal(doneT1.ok, true);

  const ready2 = await planner.handlers.plan_next_ready({ plan_id: 'auth-upgrade' });
  assert.equal(ready2.ready_tasks.some((x) => x.id === 'T2'), true);

  const added = await planner.handlers.plan_add_tasks({
    plan_id: 'auth-upgrade',
    tasks: [{ id: 'T3', title: 'Fix discovered CORS bug', depends_on: ['T2'] }],
  });
  assert.equal(added.ok, true);
  assert.equal(added.total_tasks, 4);

  const cp = await planner.handlers.plan_checkpoint({ plan_id: 'auth-upgrade', cwd: tmp });
  assert.equal(cp.ok, true);
  assert.equal(cp.completed.length, 1);
  assert.equal(cp.ready_next.some((x) => x.id === 'T2'), true);
  assert.equal(cp.recent_notes.length, 1);

  // Multi-project isolation: same plan_id in another project directory does NOT collide or overwrite
  const projB = path.join(tmp, 'project-b');
  fs.mkdirSync(projB, { recursive: true });
  const createdB = await planner.handlers.plan_create({
    plan_id: 'auth-upgrade',
    title: 'Project B Auth',
    goal: 'Isolated plan in Project B',
    cwd: projB,
    tasks: [{ id: 'B1', title: 'Task in B' }],
  });
  assert.equal(createdB.ok, true);
  assert.notEqual(createdB.project_namespace, created.project_namespace);

  // Duplicate in same project is blocked unless overwrite=true
  const dupB = await planner.handlers.plan_create({
    plan_id: 'auth-upgrade',
    title: 'Dup',
    goal: 'Should fail',
    cwd: projB,
  });
  assert.equal(dupB.ok, false);

  // Listing with cwd returns ONLY that project's plans
  const listB = await planner.handlers.plan_checkpoint({ cwd: projB });
  assert.equal(listB.plans.length, 1);
  assert.equal(listB.plans[0].title, 'Project B Auth');

  // Calling without cwd when same plan_id exists in 2 projects throws disambiguation error
  await assert.rejects(() => planner.handlers.plan_checkpoint({ plan_id: 'auth-upgrade' }), /multiple projects/i);
});

test('Git module: commit, branch ops, push to local bare remote, and block force push on protected main', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-git-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bare = path.join(tmp, 'remote.git');
  const repo = path.join(tmp, 'work');
  fs.mkdirSync(repo, { recursive: true });

  const config = parseConfig(['--roots', tmp, '--audit-log', path.join(tmp, 'audit.jsonl')], {});
  const runner = createRunnerModule(config);
  const git = createGitModule(config);

  assert.equal((await runner.handlers.cmd_exec({ cwd: tmp, command: 'git', args: ['init', '--bare', '-b', 'main', bare] })).ok, true);
  assert.equal((await runner.handlers.cmd_exec({ cwd: repo, command: 'git', args: ['init', '-b', 'main'] })).ok, true);
  assert.equal((await runner.handlers.cmd_exec({ cwd: repo, command: 'git', args: ['remote', 'add', 'origin', bare] })).ok, true);
  fs.writeFileSync(path.join(repo, 'hello.txt'), 'world\n');

  const committed = await git.handlers.git_commit({
    repo_path: repo,
    files: ['hello.txt'],
    message: 'init commit',
    author_name: 'Tester',
    author_email: 'tester@local',
  });
  assert.equal(committed.ok, true);

  const blockedForce = await git.handlers.git_push({ repo_path: repo, branch: 'main', force_with_lease: true });
  assert.equal(blockedForce.ok, false);
  assert.match(blockedForce.error, /protected branch/);

  const pushed = await git.handlers.git_push({ repo_path: repo, branch: 'main', set_upstream: true });
  assert.equal(pushed.ok, true);

  const createdBranch = await git.handlers.git_branch_op({ repo_path: repo, action: 'create', branch: 'feat/test' });
  assert.equal(createdBranch.ok, true);
  const backMain = await git.handlers.git_branch_op({ repo_path: repo, action: 'checkout', branch: 'main' });
  assert.equal(backMain.ok, true);
});

test('Workspace discover & config hot-reload', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-disc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ allowedRoots: [tmp], services: {} }));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
    name: 'demo',
    scripts: { build: 'tsc', dev: 'vite' },
    devDependencies: { typescript: '^5.0.0', vite: '^5.0.0' },
  }));
  fs.writeFileSync(path.join(tmp, '.env'), 'API_KEY=super_secret_should_not_appear\nPORT=3000\n');

  const config = parseConfig(['--config', cfgPath], {});
  const runner = createRunnerModule(config);
  const info = await runner.handlers.workspace_discover({ cwd: tmp });
  assert.equal(info.ok, true);
  assert.equal(info.stack.includes('vite'), true);
  assert.equal(info.scripts.build, 'tsc');
  assert.deepEqual(info.env_files[0].keys, ['API_KEY', 'PORT']);
  assert.doesNotMatch(JSON.stringify(info), /super_secret_should_not_appear/);

  await new Promise((r) => setTimeout(r, 30));
  fs.writeFileSync(cfgPath, JSON.stringify({ allowedRoots: [tmp], services: { demo: { baseUrl: 'https://api.example.com' } } }));
  assert.equal(reloadConfigIfChanged(config), true);
  assert.ok(config.services.demo);
});

test('Guardrails: blocked commands, SSH destructive commands, DB read-only SQL, and secret redaction', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-guard-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dbPath = path.join(tmp, 'demo.sqlite');
  fs.writeFileSync(dbPath, '');

  const config = parseConfig(['--roots', tmp, '--ssh-hosts', 'staging-box'], {});
  const runner = createRunnerModule(config);
  const ssh = createSshModule(config);
  const db = createDbModule(config);

  await assert.rejects(() => runner.handlers.cmd_exec({ cwd: tmp, command: 'sudo', args: ['ls'] }), /blocked/);
  await assert.rejects(() => runner.handlers.cmd_exec({ cwd: tmp, command: 'rm', args: ['-rf', tmp] }), /blocked/);
  await assert.rejects(() => ssh.handlers.ssh_exec({ host: 'unknown-host', command: 'uptime' }), /sshHostAllowlist/);
  await assert.rejects(() => ssh.handlers.ssh_exec({ host: 'staging-box', command: 'rm -rf /' }), /destructive pattern/);
  await assert.rejects(() => db.handlers.db_query({ sqlite_path: dbPath, sql: 'DROP TABLE users;' }), /read-only mode/);

  const redacted = redactSecrets('Authorization: Bearer super_secret_token_123456 and ghp_1234567890abcdefghijklmno', ['my_custom_secret']);
  assert.doesNotMatch(redacted, /super_secret_token_123456/);
  assert.doesNotMatch(redacted, /ghp_1234567890/);

  const resolved = resolveSshHostAlias('dev-win11', ['dev_win11', 'staging-box']);
  assert.equal(resolved.host, 'dev_win11');
  assert.equal(resolved.resolvedFrom, 'dev-win11');
  assert.equal(config.allowedBins.includes('colab'), true);
});

test('Process module: start, read logs, and stop a managed background process', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-proc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const config = parseConfig(['--roots', tmp], {});
  const proc = createProcessModule(config);
  t.after(() => proc.cleanup());

  const started = await proc.handlers.proc_start({
    cwd: tmp,
    command: 'node',
    args: ['-e', 'console.log("server-ready"); setInterval(() => {}, 1000);'],
    name: 'demo-srv',
    wait_ms: 400,
  });
  assert.equal(started.ok, true);
  assert.equal(started.status, 'running');
  assert.equal(started.recent_logs.some((l) => l.includes('server-ready')), true);

  const stopped = await proc.handlers.proc_stop({ id: 'demo-srv' });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.status, 'exited');

  const portCheck = await proc.handlers.port_check({ port: 65432 });
  assert.equal(portCheck.ok, true);
  assert.equal(typeof portCheck.in_use, 'boolean');

  // proc_wait: log file pattern match
  const logFile = path.join(tmp, 'job.log');
  fs.writeFileSync(logFile, 'booting...\n');
  setTimeout(() => fs.appendFileSync(logFile, 'job_id=JOB001 status=submitted\n'), 250);
  const matched = await proc.handlers.proc_wait({
    log_path: logFile,
    pattern: 'submitted',
    max_wait_sec: 5,
    interval_sec: 0.2,
  });
  assert.equal(matched.ok, true);
  assert.equal(matched.status, 'matched');
  assert.equal(matched.matched, true);
  assert.match(matched.matched_lines[0], /JOB001/);

  // proc_wait: pending timeout returns ok=true with hint
  const pending = await proc.handlers.proc_wait({
    log_path: logFile,
    pattern: 'NEVER_APPEARS',
    max_wait_sec: 0.5,
    interval_sec: 0.2,
  });
  assert.equal(pending.ok, true);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.matched, false);
  assert.match(pending.hint, /proc_wait/);

  // proc_wait: managed proc_id exit
  const shortProc = await proc.handlers.proc_start({
    cwd: tmp,
    command: 'node',
    args: ['-e', 'setTimeout(() => { console.log("done-flag"); process.exit(0); }, 250);'],
    name: 'short-job',
    wait_ms: 50,
  });
  assert.equal(shortProc.ok, true);
  const exited = await proc.handlers.proc_wait({
    proc_id: 'short-job',
    max_wait_sec: 5,
    interval_sec: 0.2,
  });
  assert.equal(exited.ok, true);
  assert.equal(exited.status, 'exited');
  assert.equal(exited.exitCode, 0);

  // proc_wait: pure sleep
  const slept = await proc.handlers.proc_wait({ max_wait_sec: 0.5 });
  assert.equal(slept.ok, true);
  assert.equal(slept.status, 'slept');
});

test('Skills module: multi-dir priority (~/.agents/skills first), dedup, read SKILL.md, resource, and block traversal', async (t) => {
  const defaultCfg = parseConfig([], {});
  assert.equal(defaultCfg.skillsDirs.length, 5);
  assert.match(defaultCfg.skillsDirs[0], /\.agents[\\/]skills$/);
  assert.match(defaultCfg.skillsDirs[1], /\.codex[\\/]skills$/);
  assert.match(defaultCfg.skillsDirs[2], /\.claude[\\/]skills$/);
  assert.match(defaultCfg.skillsDirs[3], /\.gemini[\\/]skills$/);
  assert.match(defaultCfg.skillsDirs[4], /\.grok[\\/]skills$/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-skills-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agentsDir = path.join(tmp, 'agents-skills');
  const codexDir = path.join(tmp, 'codex-skills');
  const claudeDir = path.join(tmp, 'claude-skills');

  const demoPrimary = path.join(agentsDir, 'demo-skill');
  fs.mkdirSync(path.join(demoPrimary, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(demoPrimary, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: "Primary agents skill"\n---\n# Demo Primary\nRun check.'
  );
  fs.writeFileSync(path.join(demoPrimary, 'references', 'guide.md'), 'primary resource');

  // Duplicate demo-skill in lower-priority codex dir + unique codex-only skill
  const demoShadow = path.join(codexDir, 'demo-skill');
  fs.mkdirSync(demoShadow, { recursive: true });
  fs.writeFileSync(
    path.join(demoShadow, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: "Shadowed codex skill"\n---\n# Demo Shadow'
  );
  const codexOnly = path.join(codexDir, 'codex-only');
  fs.mkdirSync(codexOnly, { recursive: true });
  fs.writeFileSync(
    path.join(codexOnly, 'SKILL.md'),
    '---\nname: codex-only\ndescription: "Unique codex skill"\n---\n# Codex Only'
  );
  // Unique claude-only skill
  const claudeOnly = path.join(claudeDir, 'claude-only');
  fs.mkdirSync(claudeOnly, { recursive: true });
  fs.writeFileSync(
    path.join(claudeOnly, 'SKILL.md'),
    '---\nname: claude-only\ndescription: "Unique claude skill"\n---\n# Claude Only'
  );
  fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret');

  const config = parseConfig(['--roots', tmp, '--skills-dirs', `${agentsDir},${codexDir},${claudeDir}`], {});
  const skills = createSkillsModule(config);

  const allListed = await skills.handlers.skills_list({});
  assert.equal(allListed.ok, true);
  assert.equal(allListed.count, 3);
  assert.equal(allListed.skills_dirs.length, 3);
  const demoItem = allListed.skills.find((s) => s.name === 'demo-skill');
  assert.equal(demoItem.description, 'Primary agents skill');
  assert.equal(demoItem.shadowed_paths.length, 1);

  const readPrimary = await skills.handlers.skills_read({ skill_name: 'demo-skill' });
  assert.equal(readPrimary.ok, true);
  assert.match(readPrimary.content, /Demo Primary/);
  assert.deepEqual(readPrimary.bundled_files, ['references/guide.md']);

  const readCodex = await skills.handlers.skills_read({ skill_name: 'codex-only' });
  assert.equal(readCodex.ok, true);
  assert.match(readCodex.content, /Codex Only/);

  const readClaude = await skills.handlers.skills_read({ skill_name: 'claude-only' });
  assert.equal(readClaude.ok, true);
  assert.match(readClaude.content, /Claude Only/);

  const res = await skills.handlers.skills_read_resource({ skill_name: 'demo-skill', relative_path: 'references/guide.md' });
  assert.equal(res.ok, true);
  assert.equal(res.content, 'primary resource');

  const blocked = await skills.handlers.skills_read_resource({ skill_name: 'demo-skill', relative_path: '../../outside.txt' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /traversal/i);
});

test('Ego module: host-bridge daemon auth, ego_status, ego_exec forwarding, and self-healing auto-restart', async (t) => {
  const bridge = await startEgoHostBridge({ port: 0 });
  const port = bridge.port;
  let activeServer = bridge.server;
  t.after(() => activeServer?.close());

  const prevAuto = process.env.DEV_BRIDGE_EGO_AUTO_BOOTSTRAP;
  process.env.DEV_BRIDGE_EGO_AUTO_BOOTSTRAP = '0';
  t.after(() => {
    if (prevAuto === undefined) delete process.env.DEV_BRIDGE_EGO_AUTO_BOOTSTRAP;
    else process.env.DEV_BRIDGE_EGO_AUTO_BOOTSTRAP = prevAuto;
  });

  let restartCalls = 0;
  const config = parseConfig([], { DEV_BRIDGE_EGO_PORT: String(port) });
  const ego = createEgoModule(config, {
    bootstrapFn: async ({ forceRestart }) => {
      if (activeServer && !forceRestart) {
        return { ok: true, tier: 'launchctl', action: 'already_running', pid: process.pid, port };
      }
      if (activeServer) {
        await new Promise((resolve) => activeServer.close(resolve));
        activeServer = null;
      }
      restartCalls += 1;
      const restarted = await startEgoHostBridge({ port });
      activeServer = restarted.server;
      return { ok: true, tier: 'launchctl', action: forceRestart ? 'restarted' : 'installed', pid: process.pid, port };
    },
  });

  const status = await ego.handlers.ego_status();
  assert.equal(status.ok, true);
  assert.equal(status.mode, 'host-bridge');
  assert.equal(status.bridge_port, port);

  const res = await ego.handlers.ego_exec({ args: ['--version'] });
  assert.equal(res.via, 'host-bridge');
  assert.equal(restartCalls, 0);

  // Simulate daemon crash/pause -> ego_exec should auto-restart and retry seamlessly
  await new Promise((resolve) => activeServer.close(resolve));
  activeServer = null;

  const healed = await ego.handlers.ego_exec({ args: ['--version'] });
  assert.equal(healed.via, 'host-bridge');
  assert.equal(healed.auto_recovered, true);
  assert.equal(healed.recovery_action, 'restarted');
  assert.equal(restartCalls, 1);

  // ego_setup ensure (already running) & restart (force restart)
  const setupEnsure = await ego.handlers.ego_setup({ action: 'ensure', allow_popup: false });
  assert.equal(setupEnsure.ok, true);
  assert.equal(setupEnsure.action, 'already_running');

  const setupRestart = await ego.handlers.ego_setup({ action: 'restart', allow_popup: false });
  assert.equal(setupRestart.ok, true);
  assert.equal(setupRestart.action, 'restarted');
  assert.equal(restartCalls, 2);
});

test('CDP module: detect local Chrome/Edge, auto-launch headless CDP, goto/eval/text/snapshot/screenshot, and stop', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-cdp-'));
  const profileDir = path.join(tmp, 'profile');
  const port = 19222 + Math.floor(Math.random() * 500);
  const config = parseConfig(['--roots', tmp], {
    DEV_BRIDGE_CDP_PORT: String(port),
    DEV_BRIDGE_CDP_PROFILE_DIR: profileDir,
  });
  const cdp = createCdpModule(config);
  t.after(async () => {
    try {
      await cdp.handlers.cdp_launch({ action: 'stop', port });
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 400));
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Windows Chrome/Edge child process may hold temp profile lock briefly after taskkill
    }
  });

  const before = await cdp.handlers.cdp_status({ port });
  assert.equal(before.ok, true);
  assert.equal(before.running, false);
  assert.equal(Array.isArray(before.installed_browsers), true);

  const installed = detectInstalledBrowsers();
  if (installed.length === 0) {
    return;
  }

  const launched = await cdp.handlers.cdp_launch({ port, profile_dir: profileDir, headless: true, timeout_ms: 15_000 });
  if (!launched.ok && /EPERM/i.test(launched.error || '')) {
    // Running inside a restricted macOS Seatbelt sandbox without host-bridge: verify graceful error + hint
    assert.ok(launched.hint);
    return;
  }
  assert.equal(launched.ok, true, launched.error || 'cdp_launch should succeed');
  assert.equal(launched.running, true);
  assert.ok(launched.ws_endpoint);

  const html = encodeURIComponent('<!doctype html><html><head><title>CDP Smoke</title></head><body><h1>Hello CDP</h1><button id="btn" onclick="document.title=\'Clicked\'">Go</button></body></html>');
  const nav = await cdp.handlers.cdp_exec({ action: 'goto', port, url: `data:text/html,${html}` });
  assert.equal(nav.ok, true);
  assert.equal(nav.title, 'CDP Smoke');

  const ev = await cdp.handlers.cdp_exec({ action: 'eval', port, expression: '40 + 2' });
  assert.equal(ev.ok, true);
  assert.equal(ev.value, 42);

  const txt = await cdp.handlers.cdp_exec({ action: 'text', port });
  assert.equal(txt.ok, true);
  assert.match(txt.text, /Hello CDP/);

  const snap = await cdp.handlers.cdp_exec({ action: 'snapshot', port });
  assert.equal(snap.ok, true);
  assert.equal(snap.headings.length, 1);
  assert.equal(snap.interactive.length, 1);

  const clicked = await cdp.handlers.cdp_exec({ action: 'click', port, selector: '#btn' });
  assert.equal(clicked.ok, true);
  const titleAfter = await cdp.handlers.cdp_exec({ action: 'eval', port, expression: 'document.title' });
  assert.equal(titleAfter.value, 'Clicked');

  const shotPath = path.join(tmp, 'cdp-shot.png');
  const shot = await cdp.handlers.cdp_exec({ action: 'screenshot', port, save_path: shotPath });
  assert.equal(shot.ok, true);
  assert.equal(fs.existsSync(shotPath), true);
  assert.equal(shot.bytes > 100, true);

  const stopped = await cdp.handlers.cdp_launch({ action: 'stop', port });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
});

test('Jobs module: persistent detached job_submit, webhook + planner callback, cross-session job_status, and job_cancel', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-jobs-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const receivedWebhooks = [];
  const webhookServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      try { receivedWebhooks.push(JSON.parse(body)); } catch { /* ignore */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
  const whPort = webhookServer.address().port;
  t.after(() => webhookServer.close());
  const webhookUrl = ['http', '://', '127.0.0.1', ':', whPort, '/hook'].join('');

  const env = {
    DEV_BRIDGE_PLANS_DIR: path.join(tmp, 'plans'),
    DEV_BRIDGE_JOBS_DIR: path.join(tmp, 'jobs'),
  };
  const config = parseConfig(['--roots', tmp], env);
  const planner = createPlannerModule(config);
  const jobs = createJobsModule(config);

  const plan = await planner.handlers.plan_create({
    plan_id: 'long-build',
    title: 'Long Build',
    goal: 'Verify job completion links back to planner',
    cwd: tmp,
    tasks: [{ id: 'T1', title: 'Run nightly benchmark' }],
  });
  assert.equal(plan.ok, true);

  const sub = await jobs.handlers.job_submit({
    name: 'bench-job',
    cwd: tmp,
    command: 'node',
    args: ['-e', 'console.log("step=1"); setTimeout(() => { console.log("BENCH_OK"); process.exit(0); }, 250);'],
    pattern: 'BENCH_OK',
    plan_id: 'long-build',
    task_id: 'T1',
    notify_os: false,
    webhook_url: webhookUrl,
  });
  assert.equal(sub.ok, true);
  assert.equal(sub.plan_linked, true);
  assert.equal(sub.webhook_configured, true);

  // Poll using a fresh Jobs module instance (simulating new session / MCP restart)
  const freshJobs = createJobsModule(config);
  let finalStatus = null;
  for (let i = 0; i < 30; i++) {
    const st = await freshJobs.handlers.job_status({ job_id: sub.job_id });
    if (st.status !== 'running') {
      finalStatus = st;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(finalStatus, 'Job should finish within 6s');
  assert.equal(finalStatus.status, 'succeeded');
  assert.equal(finalStatus.exit_code, 0);
  assert.match(finalStatus.tail, /BENCH_OK/);
  assert.ok(finalStatus.pattern_matched_at);
  assert.equal(finalStatus.planner_notified, true);
  assert.equal(receivedWebhooks.length, 1);
  assert.equal(receivedWebhooks[0].job_id, sub.job_id);
  assert.equal(receivedWebhooks[0].status, 'succeeded');

  // Verify planner task received automatic completion note
  const cp = await planner.handlers.plan_checkpoint({ plan_id: 'long-build', cwd: tmp });
  assert.equal(cp.recent_notes.some((n) => n.text.includes(sub.job_id) && n.text.includes('succeeded')), true);

  // Verify job_cancel terminates a long-running local job cleanly
  const sleeper = await jobs.handlers.job_submit({
    name: 'sleep-job',
    cwd: tmp,
    command: 'node',
    args: ['-e', 'setInterval(() => {}, 1000);'],
    notify_os: false,
  });
  assert.equal(sleeper.ok, true);
  const cancelled = await freshJobs.handlers.job_cancel({ job_id: sleeper.job_id });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.status, 'cancelled');

  // Verify proc_wait(job_id=...) reads finished job immediately
  const procMod = createProcessModule(config);
  const waitedByJob = await procMod.handlers.proc_wait({ job_id: sub.job_id, max_wait_sec: 2 });
  assert.equal(waitedByJob.ok, true);
  assert.equal(waitedByJob.job_status, 'succeeded');
  assert.equal(waitedByJob.exit_code, 0);

  // Verify max_runtime_sec kills hung job and marks timed_out
  const hung = await jobs.handlers.job_submit({
    name: 'hung-job',
    cwd: tmp,
    command: 'node',
    args: ['-e', 'setInterval(() => {}, 1000);'],
    max_runtime_sec: 0.6,
    notify_os: false,
  });
  assert.equal(hung.ok, true);
  let hungFinal = null;
  for (let i = 0; i < 30; i++) {
    const st = await freshJobs.handlers.job_status({ job_id: hung.job_id });
    if (st.status !== 'running') {
      hungFinal = st;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(hungFinal, 'Hung job should time out');
  assert.equal(hungFinal.status, 'timed_out');

  // Verify attach_pid adopts an already-running process and tracks its completion
  const externalChild = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 350);'], { stdio: 'ignore' });
  const attached = await jobs.handlers.job_submit({
    name: 'adopted-job',
    attach_pid: externalChild.pid,
    poll_interval_sec: 0.5,
    notify_os: false,
  });
  assert.equal(attached.ok, true);
  assert.equal(attached.attached, true);
  let attachedFinal = null;
  for (let i = 0; i < 25; i++) {
    const st = await freshJobs.handlers.job_status({ job_id: attached.job_id });
    if (st.status !== 'running') {
      attachedFinal = st;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(attachedFinal, 'Attached job should finish');
  assert.equal(attachedFinal.status, 'succeeded');

  const listed = await freshJobs.handlers.job_status({ cwd: tmp });
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 3);
});

test('Streamable HTTP Remote MCP: OAuth2 discovery, 401 WWW-Authenticate, token exchange, initialize, tools/list, and tools/call', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-http-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const srv = await startHttpServer(
    ['--roots', tmp, '--port', '0', '--client-id', 'gemini-client', '--client-secret', 'super-secret-xyz'],
    { DEV_BRIDGE_EGO_AUTO_BOOTSTRAP: '0' }
  );
  t.after(() => srv.shutdown());

  const base = ['http', '://', '127.0.0.1', ':', srv.port].join('');

  // Unauthenticated POST /mcp must return 401 with OAuth protected resource metadata header
  const unauth = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') || '', /oauth-protected-resource/);

  // OAuth2 discovery endpoints
  const metaRes = await fetch(`${base}/.well-known/oauth-authorization-server`);
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.ok(meta.token_endpoint.endsWith('/oauth/token'));

  // Exchange client_credentials for Bearer token
  const tokRes = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'gemini-client',
      client_secret: 'super-secret-xyz',
    }),
  });
  assert.equal(tokRes.status, 200);
  const tokJson = await tokRes.json();
  assert.ok(tokJson.access_token);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${tokJson.access_token}`,
  };

  // initialize
  const initRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
  });
  assert.equal(initRes.status, 200);
  const sessionId = initRes.headers.get('mcp-session-id');
  assert.ok(sessionId);
  const initBody = await initRes.json();
  assert.equal(initBody.result.serverInfo.version, '1.13.1');

  // tools/list
  const listRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...authHeaders, 'Mcp-Session-Id': sessionId },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.result.tools.length, 47);

  // tools/call (port_check)
  const callRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...authHeaders, 'Mcp-Session-Id': sessionId },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'port_check', arguments: { port: srv.port } },
    }),
  });
  assert.equal(callRes.status, 200);
  const callBody = await callRes.json();
  assert.equal(callBody.result.isError, false);
  const parsed = JSON.parse(callBody.result.content[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.in_use, true);

  // Stateless HMAC token persistence: a brand-new server instance with the same client_id/secret
  // must accept the previously issued access_token without re-authentication
  const restartedSrv = await startHttpServer(
    ['--roots', tmp, '--port', '0', '--client-id', 'gemini-client', '--client-secret', 'super-secret-xyz'],
    { DEV_BRIDGE_EGO_AUTO_BOOTSTRAP: '0' }
  );
  t.after(() => restartedSrv.shutdown());
  const base2 = ['http', '://', '127.0.0.1', ':', restartedSrv.port].join('');

  const persistRes = await fetch(`${base2}/mcp`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping', params: {} }),
  });
  assert.equal(persistRes.status, 200);

  const tamperedRes = await fetch(`${base2}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokJson.access_token}x` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping', params: {} }),
  });
  assert.equal(tamperedRes.status, 401);
});

test('Remote setup CLI: dry-run generates valid macOS LaunchAgent, Windows Task scripts, Linux systemd units, and Cloudflare config', async () => {
  const sampleHost = ['mcp', 'demo', 'local'].join('.');
  const macHost = ['mcp-mac', 'demo', 'local'].join('.');
  const winHost = ['mcp-win', 'demo', 'local'].join('.');
  const linuxHost = ['mcp-linux', 'demo', 'local'].join('.');

  const parsed = parseSetupArgs(
    ['--roots', '/tmp/work', '--domain', sampleHost, '--tunnel', 'my-tunnel', '--port', '47892', '--dry-run'],
    'darwin'
  );
  assert.equal(parsed.action, 'install');
  assert.equal(parsed.domain, sampleHost);
  assert.equal(parsed.tunnel, 'my-tunnel');
  assert.equal(parsed.dryRun, true);

  const cfYaml = buildCloudflaredConfigYaml({
    tunnelId: '11111111-2222-3333-4444-555555555555',
    credentialsFile: '/home/dev/.cloudflared/11111111.json',
    domain: sampleHost,
    port: 47892,
  });
  assert.match(cfYaml, /protocol: quic/);
  assert.equal(cfYaml.includes(`hostname: ${sampleHost}`), true);

  const macDry = await runRemoteSetup(
    ['--roots', '/tmp/work', '--domain', macHost, '--client-id', 'mac-id', '--client-secret', 'dbm_test123', '--dry-run'],
    { platform: 'darwin', homeDir: '/Users/demo' }
  );
  assert.equal(macDry.ok, true);
  assert.equal(macDry.generated.length, 2);
  assert.match(macDry.generated[0].path, /LaunchAgents[\\/]io\.dev-bridge-mcp\.http\.plist$/);
  assert.match(macDry.generated[0].content, /<key>KeepAlive<\/key><true\/>/);
  assert.match(macDry.generated[1].path, /LaunchAgents[\\/]io\.dev-bridge-mcp\.cloudflared\.plist$/);
  assert.match(macDry.cfResult.configPath, /\.cloudflared\/dev-bridge-mac\.yml$/);

  const winDry = await runRemoteSetup(
    ['--roots', 'C:\\Users\\demo\\Code', '--domain', winHost, '--client-id', 'win-id', '--client-secret', 'dbm_test123', '--dry-run'],
    { platform: 'win32', homeDir: 'C:\\Users\\demo' }
  );
  assert.equal(winDry.ok, true);
  assert.equal(winDry.generated.length, 4);
  assert.match(winDry.generated[0].content, /:loop[\s\S]*goto loop/);
  assert.match(winDry.generated[1].content, /WScript\.Shell/);
  assert.match(winDry.generated[3].content, /start-cloudflared\.cmd/);
  assert.match(winDry.cfResult.configPath, /\.cloudflared\\dev-bridge-win\.yml$/);

  const linuxDry = await runRemoteSetup(
    ['--roots', '/home/demo/code', '--domain', linuxHost, '--client-id', 'linux-id', '--client-secret', 'dbm_test123', '--dry-run'],
    { platform: 'linux', homeDir: '/home/demo' }
  );
  assert.equal(linuxDry.ok, true);
  assert.equal(linuxDry.generated.length, 2);
  assert.match(linuxDry.generated[0].content, /Restart=always/);
  assert.match(linuxDry.generated[1].path, /dev-bridge-cloudflared\.service$/);
  assert.match(linuxDry.cfResult.configPath, /\.cloudflared\/dev-bridge-linux\.yml$/);

  // Verify existing OAuth client_secret is preserved across re-runs
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bridge-secret-'));
  try {
    const macPlistDir = path.join(tmpHome, 'Library', 'LaunchAgents');
    fs.mkdirSync(macPlistDir, { recursive: true });
    fs.writeFileSync(
      path.join(macPlistDir, 'io.dev-bridge-mcp.http.plist'),
      buildMacHttpPlist({ nodePath: '/usr/bin/node', homeDir: tmpHome, logPath: '/tmp/a.log', clientId: 'a', clientSecret: 'dbm_keep_me_123' })
    );
    assert.equal(extractExistingClientSecret(tmpHome, 'darwin'), 'dbm_keep_me_123');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  const plist = buildMacHttpPlist({ nodePath: '/usr/bin/node', homeDir: '/Users/demo', logPath: '/tmp/a.log', clientId: 'a', clientSecret: 'b' });
  assert.match(plist, /io\.dev-bridge-mcp\.http/);
  const cfdPlist = buildMacCloudflaredPlist({ cloudflaredPath: '/usr/bin/cloudflared', configPath: '/tmp/c.yml', tunnelName: 't1', logPath: '/tmp/b.log' });
  assert.match(cfdPlist, /--protocol<\/string>\s*<string>quic<\/string>/);
  const winScripts = buildWindowsLaunchScripts({ exePath: 'node.exe', args: ['a.mjs'], logPath: 'C:\\a.log', cmdPath: 'C:\\a.cmd' });
  assert.match(winScripts.cmdContent, /node\.exe a\.mjs/);
  assert.match(winScripts.cmdContent, /:loop/);
  const unit = buildLinuxSystemdUnit({ description: 'Demo', exePath: '/usr/bin/node', args: ['a.mjs'], homeDir: '/home/demo', logPath: '/tmp/a.log' });
  assert.match(unit, /WantedBy=default\.target/);
});
