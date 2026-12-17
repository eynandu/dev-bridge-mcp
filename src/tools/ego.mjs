import fs from 'node:fs';
import {
  CLICKABLE_INSTALLER_PATH,
  INSTALL_SCRIPT,
  PLIST_PATH,
  callBridge,
  checkBridgeHealth,
  ensureBridgeRunning,
  uninstallBridgeService,
  writeClickableInstaller,
} from '../ego-service.mjs';
import { log, runProcess } from '../proc.mjs';

export function createEgoModule(config, { bootstrapFn = ensureBridgeRunning } = {}) {
  const port = config.egoBridgePort || 47891;

  // Non-blocking background self-bootstrap on MCP startup (disabled in unit tests via env)
  if (process.platform === 'darwin' && process.env.DEV_BRIDGE_EGO_AUTO_BOOTSTRAP !== '0') {
    void bootstrapFn({ port, forceRestart: false, allowPopup: false })
      .then((res) => {
        if (res?.ok && res.action !== 'already_running') {
          log(`ego-host-bridge auto-bootstrapped on startup (action=${res.action}, pid=${res.pid}, port=${res.port})`);
        }
      })
      .catch(() => {
        // Silent best-effort on startup; ego_status / ego_exec / ego_setup will report details if needed
      });
  }

  const tools = [
    {
      name: 'ego_status',
      description: 'Check ego-browser CLI, macOS LaunchAgent installation, and host-bridge daemon health. Supports optional auto_heal=true to automatically start/restart the daemon if paused or down.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          auto_heal: {
            type: 'boolean',
            description: 'If true and the host bridge is down, attempt silent auto-start/restart before reporting status. Default false.',
          },
        },
      },
    },
    {
      name: 'ego_setup',
      description: 'Install, restart, or repair the macOS ego-host-bridge LaunchAgent daemon so ego-browser works seamlessly from sandboxed GUI apps. Uses 3-tier recovery: silent launchctl -> macOS authorization popup -> clickable installer.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['ensure', 'restart', 'uninstall'],
            description: '"ensure" installs/starts if down (default); "restart" force-restarts the daemon; "uninstall" unloads and removes the LaunchAgent.',
          },
          allow_popup: {
            type: 'boolean',
            description: 'If silent launchctl is blocked by sandbox, allow macOS native authorization popup via osascript. Default true.',
          },
        },
      },
    },
    {
      name: 'ego_exec',
      description: 'Execute ego-browser commands or multi-line JavaScript automation scripts (TaskSpace, goto, snapshot, click, fill, screenshot, mouse, keyboard, evaluate, fetch, cdp) via the host-bridge daemon with automatic self-healing restart on crash/pause and direct CLI fallback.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          script: {
            type: 'string',
            description: 'JavaScript code to run in "ego-browser nodejs" (supports multi-line ESM, TaskSpace APIs, etc.). Mutually optional with args.',
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Explicit ego-browser CLI arguments (e.g. ["skill"], ["import", "list"], ["--version"]). Defaults to ["nodejs"] when script is provided.',
          },
          timeout_ms: {
            type: 'number',
            description: 'Execution timeout in ms, default 120000.',
          },
          auto_heal: {
            type: 'boolean',
            description: 'Automatically install/restart ego-host-bridge and retry once if the bridge is unreachable or crashed. Default true.',
          },
          allow_popup: {
            type: 'boolean',
            description: 'Allow macOS authorization dialog during auto-heal if silent launchctl is blocked. Default true.',
          },
        },
      },
    },
  ];

  const handlers = {
    async ego_status({ auto_heal = false } = {}) {
      let health = await checkBridgeHealth(port, 3000);
      let recovery = null;

      if (!health.healthy && auto_heal) {
        recovery = await bootstrapFn({ port, forceRestart: false, allowPopup: false });
        if (recovery?.ok) {
          health = await checkBridgeHealth(port, 3000);
        }
      }

      const installCmd = `${process.execPath} ${INSTALL_SCRIPT}`;
      const plistInstalled = fs.existsSync(PLIST_PATH);

      if (health.healthy) {
        const ver = await callBridge(port, 'POST', '/run', { args: ['--version'], timeoutMs: 5000 }, 8000);
        return {
          ok: true,
          mode: 'host-bridge',
          bridge_port: port,
          bridge_pid: health.pid,
          uptime_sec: health.uptimeSec,
          launch_agent_installed: plistInstalled,
          ego_version: (ver.data?.stdout || ver.data?.stderr || '').trim(),
          ...(recovery ? { auto_healed: true, recovery } : {}),
          install_command: installCmd,
        };
      }

      const directVer = await runProcess('ego-browser', ['--version'], { timeoutMs: 5000, extraPath: config.extraPath });
      return {
        ok: true,
        mode: 'direct-only',
        bridge_running: false,
        bridge_port: port,
        launch_agent_installed: plistInstalled,
        bridge_error: health.error,
        ego_cli_available: directVer.code === 0,
        ego_version: (directVer.stdout || directVer.stderr).trim() || null,
        ...(recovery ? { recovery } : {}),
        clickable_installer: fs.existsSync(CLICKABLE_INSTALLER_PATH) ? CLICKABLE_INSTALLER_PATH : writeClickableInstaller(port),
        install_command: installCmd,
        hint: 'Call ego_setup to auto-install/restart the host bridge, or double-click clickable_installer if sandboxed.',
      };
    },

    async ego_setup({ action = 'ensure', allow_popup = true } = {}) {
      if (action === 'uninstall') {
        const res = await uninstallBridgeService();
        return { ...res, action: 'uninstall' };
      }

      const res = await bootstrapFn({
        port,
        forceRestart: action === 'restart',
        allowPopup: Boolean(allow_popup),
      });

      return {
        ...res,
        requested_action: action,
        launch_agent_installed: fs.existsSync(PLIST_PATH),
      };
    },

    async ego_exec({ script, args, timeout_ms = 120_000, auto_heal = true, allow_popup = true } = {}) {
      let finalArgs = Array.isArray(args) && args.length > 0 ? args.map(String) : null;
      let stdinText = '';

      if (typeof script === 'string' && script.trim()) {
        if (!finalArgs) finalArgs = ['nodejs'];
        stdinText = script;
      } else if (!finalArgs) {
        return { ok: false, error: 'Provide either "script" (for ego-browser nodejs) or "args" (for ego-browser CLI).' };
      }

      // 1. Prefer host-side LaunchAgent bridge (outside Gemini App XPC sandbox)
      let bridgeRes = await callBridge(
        port,
        'POST',
        '/run',
        { args: finalArgs, stdin: stdinText, timeoutMs: timeout_ms },
        timeout_ms + 5000
      );

      let recovery = null;
      const bridgeDown = !bridgeRes.connected || (bridgeRes.status && bridgeRes.status >= 500);

      // 2. Self-healing: if bridge is down/paused/crashed, auto-install or force-restart and retry once
      if (bridgeDown && auto_heal) {
        recovery = await bootstrapFn({
          port,
          forceRestart: true,
          allowPopup: Boolean(allow_popup),
        });
        if (recovery?.ok) {
          bridgeRes = await callBridge(
            port,
            'POST',
            '/run',
            { args: finalArgs, stdin: stdinText, timeoutMs: timeout_ms },
            timeout_ms + 5000
          );
        }
      }

      if (bridgeRes.connected && bridgeRes.status === 200 && bridgeRes.data) {
        return {
          ...bridgeRes.data,
          via: 'host-bridge',
          ...(recovery?.ok ? { auto_recovered: true, recovery_action: recovery.action, recovery_tier: recovery.tier } : {}),
        };
      }

      // 3. Fallback to direct CLI execution (works in unsandboxed hosts like Claude Code / Codex)
      const directArgs = stdinText && finalArgs.length === 1 && finalArgs[0] === 'nodejs'
        ? ['nodejs', '-e', stdinText]
        : finalArgs;

      const direct = await runProcess('ego-browser', directArgs, {
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });

      const xpcBlocked = /hiservices-xpcservice|Failed to start ego lite/i.test(direct.stderr);
      return {
        ok: direct.code === 0,
        via: 'direct',
        code: direct.code,
        elapsedMs: direct.elapsedMs,
        timedOut: direct.timedOut,
        stdout: direct.stdout,
        stderr: direct.stderr,
        ...(recovery ? { recovery } : {}),
        ...(xpcBlocked
          ? {
              clickable_installer: writeClickableInstaller(port),
              hint: `ego-browser was blocked by macOS XPC sandbox and auto-bootstrap could not bypass it. Double-click ${CLICKABLE_INSTALLER_PATH} or run in Terminal: ${process.execPath} ${INSTALL_SCRIPT}`,
            }
          : {}),
      };
    },
  };

  return { tools, handlers };
}
