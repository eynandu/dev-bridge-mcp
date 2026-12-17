import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeRealpath } from '../config.mjs';

const WORKFLOW_GUIDES = {
  full: {
    name: 'Superpowers x Beads 长程研发闭环',
    phases: [
      '1. Brainstorm（收敛设计）：动手改代码前先调用 workspace_discover 摸底项目，明确目标、边界、约束与改动范围。',
      '2. Plan（拆解任务图）：调用 plan_create（传入项目 cwd）拆成细粒度子任务，每项写明 files、depends_on、acceptance_criteria 与 verify_cmd。',
      '3. Isolate（可选隔离）：大型跨模块改动可用 git_branch_op(create) 拉出隔离分支并先跑基线测试。',
      '4. Execute（按图推进）：每次调用 plan_next_ready 取无阻塞任务 -> 标记 in_progress -> 优先先写/补测试再写最小实现 -> 中途发现的新问题用 plan_add_tasks 挂入图内，绝不丢弃。',
      '5. Verify（证据门禁）：每项任务必须通过 project_run_script / cmd_exec 实跑验证，带着真实结果调用 plan_update_task(status="done", evidence="...")；无证据不得结单。',
      '6. Checkpoint & Ship（断点与交付）：阶段性调用 plan_checkpoint 留存快照；全部完成后跑全量回归，用 git_commit + git_push / git_pr_create 交付。',
    ],
  },
  debug: {
    name: '四阶段系统排错（Systematic Debugging）',
    phases: [
      '1. Reproduce：先用最小命令/测试稳定复现故障，记录完整报错与状态。',
      '2. Root-Cause Trace：沿着调用链、数据流或数据库/日志（db_query / docker_logs / ssh_exec）定位根因，禁止盲猜试错。',
      '3. Fix with Test：先补一个能复现该 Bug 的回归测试，再做最小改动使其通过。',
      '4. Verify：重跑相关套件并记录 evidence 后再标记任务完成。',
    ],
  },
  resume: {
    name: '跨会话 / 压缩后无缝续跑',
    phases: [
      '1. 调用 plan_checkpoint(cwd=<项目目录>) 只列出当前项目的计划，不受其他项目干扰。',
      '2. 调用 plan_next_ready(plan_id, cwd=<项目目录>) 获取当前无阻塞的下一步任务及其根目标血缘上下文。',
      '3. 直接从中断点继续执行，无需重复扫描整个仓库。',
    ],
  },
};

function sanitizeSlug(raw) {
  return (
    String(raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'plan'
  );
}

/**
 * Deterministic per-project namespace directory: "<folder-name>-<8-char-hash>"
 * Prevents cross-project plan_id collisions even when two projects share the same folder name or plan_id.
 */
function projectNamespace(cwd) {
  if (!cwd) return '_global';
  const real = safeRealpath(cwd);
  const base = sanitizeSlug(path.basename(real));
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

function detectCycle(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map();
  function dfs(id, trail) {
    const s = state.get(id) || 0;
    if (s === 1) return [...trail, id];
    if (s === 2) return null;
    state.set(id, 1);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.depends_on || []) {
        if (!byId.has(dep)) continue;
        const cyc = dfs(dep, [...trail, id]);
        if (cyc) return cyc;
      }
    }
    state.set(id, 2);
    return null;
  }
  for (const t of tasks) {
    const cyc = dfs(t.id, []);
    if (cyc) return cyc;
  }
  return null;
}

function buildLineage(task, byId) {
  const chain = [];
  let cur = task;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(`${cur.id}: ${cur.title}`);
    cur = cur.parent_id ? byId.get(cur.parent_id) : null;
  }
  return chain;
}

export function createPlannerModule(config) {
  const plansDir = safeRealpath(config.plansDir);

  function cleanPlanId(planId) {
    const clean = String(planId || '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '');
    if (!clean) throw new Error('Invalid plan_id.');
    return clean;
  }

  function planPathFor(planId, cwd) {
    const ns = projectNamespace(cwd);
    return path.join(plansDir, ns, `${cleanPlanId(planId)}.json`);
  }

  function listAllPlanFiles(filterCwd) {
    if (!fs.existsSync(plansDir)) return [];
    if (filterCwd) {
      const nsDir = path.join(plansDir, projectNamespace(filterCwd));
      if (!fs.existsSync(nsDir)) return [];
      return fs
        .readdirSync(nsDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => path.join(nsDir, f));
    }
    const results = [];
    for (const entry of fs.readdirSync(plansDir, { withFileTypes: true })) {
      const full = path.join(plansDir, entry.name);
      if (entry.isDirectory()) {
        for (const f of fs.readdirSync(full)) {
          if (f.endsWith('.json')) results.push(path.join(full, f));
        }
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        // Legacy flat file compatibility
        results.push(full);
      }
    }
    return results;
  }

  function resolveExistingPlanFile(planId, cwd) {
    const clean = cleanPlanId(planId);
    if (cwd) {
      const exact = planPathFor(clean, cwd);
      if (fs.existsSync(exact)) return exact;
      throw new Error(`Plan "${clean}" not found in project "${safeRealpath(cwd)}".`);
    }
    // No cwd provided: search across namespaces; fail cleanly if ambiguous across multiple projects
    const matches = listAllPlanFiles().filter((file) => path.basename(file, '.json') === clean);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const projects = matches.map((f) => path.basename(path.dirname(f)));
      throw new Error(
        `Plan "${clean}" exists in multiple projects (${projects.join(', ')}). Pass "cwd" to disambiguate.`
      );
    }
    throw new Error(`Plan not found: ${clean}`);
  }

  function loadPlan(planId, cwd) {
    const file = resolveExistingPlanFile(planId, cwd);
    return { plan: JSON.parse(fs.readFileSync(file, 'utf8')), file };
  }

  function savePlan(plan, filePath) {
    const target = filePath || planPathFor(plan.id, plan.cwd);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    plan.updated_at = new Date().toISOString();
    const tmp = `${target}.tmp_${process.pid}_${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(plan, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return target;
  }

  function normalizeTask(raw, fallbackId) {
    const id = String(raw.id || fallbackId).trim();
    return {
      id,
      title: String(raw.title || '').trim() || id,
      parent_id: raw.parent_id ? String(raw.parent_id).trim() : null,
      depends_on: Array.isArray(raw.depends_on) ? [...new Set(raw.depends_on.map(String))] : [],
      priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 2,
      status: ['todo', 'in_progress', 'blocked', 'done', 'cancelled'].includes(raw.status) ? raw.status : 'todo',
      files: Array.isArray(raw.files) ? raw.files.map(String) : [],
      acceptance_criteria: Array.isArray(raw.acceptance_criteria) ? raw.acceptance_criteria.map(String) : [],
      verify_cmd: raw.verify_cmd ? String(raw.verify_cmd) : null,
      evidence: raw.evidence ? String(raw.evidence) : null,
      commit_sha: raw.commit_sha ? String(raw.commit_sha) : null,
      notes: Array.isArray(raw.notes) ? raw.notes : [],
      created_at: raw.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }

  const tools = [
    {
      name: 'plan_workflow_guide',
      description: 'Return the built-in Superpowers x Beads structured workflow SOP for long-horizon planning, systematic debugging, or cross-session resume.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['full', 'debug', 'resume'], description: 'Workflow SOP mode. Default "full".' },
        },
      },
    },
    {
      name: 'plan_create',
      description: 'Create a project-isolated persistent DAG task plan (stored under ~/.dev-bridge-mcp/plans/<project-hash>/, never polluting Git) with cycle detection and acceptance criteria.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: 'Optional custom plan ID (scoped to cwd project namespace).' },
          title: { type: 'string', description: 'Short plan title.' },
          goal: { type: 'string', description: 'Root objective and definition of success.' },
          cwd: { type: 'string', description: 'Project root directory (strongly recommended to isolate plans per project).' },
          design_notes: { type: 'string', description: 'Optional brainstorming/architecture decisions.' },
          overwrite: { type: 'boolean', description: 'Allow overwriting an existing plan with the same plan_id in the same project. Default false.' },
          tasks: {
            type: 'array',
            description: 'Initial tasks with optional depends_on, parent_id, files, acceptance_criteria, verify_cmd.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                parent_id: { type: 'string' },
                depends_on: { type: 'array', items: { type: 'string' } },
                priority: { type: 'number', description: '0=P0 highest, 1=P1, 2=P2 default.' },
                files: { type: 'array', items: { type: 'string' } },
                acceptance_criteria: { type: 'array', items: { type: 'string' } },
                verify_cmd: { type: 'string' },
              },
              required: ['title'],
            },
          },
        },
        required: ['title', 'goal'],
      },
    },
    {
      name: 'plan_add_tasks',
      description: 'Append new subtasks or discovered bugs/tech-debt into an existing plan with dependency cycle detection.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: 'Target plan ID.' },
          cwd: { type: 'string', description: 'Project directory to scope lookup.' },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                parent_id: { type: 'string' },
                depends_on: { type: 'array', items: { type: 'string' } },
                priority: { type: 'number' },
                files: { type: 'array', items: { type: 'string' } },
                acceptance_criteria: { type: 'array', items: { type: 'string' } },
                verify_cmd: { type: 'string' },
              },
              required: ['title'],
            },
          },
        },
        required: ['plan_id', 'tasks'],
      },
    },
    {
      name: 'plan_next_ready',
      description: 'Compute all unblocked "todo" tasks whose dependencies are complete, returning them with root-to-task lineage, target files, acceptance criteria, and verify commands.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: 'Plan ID.' },
          cwd: { type: 'string', description: 'Project directory to scope lookup.' },
          limit: { type: 'number', description: 'Max ready tasks to return. Default 5.' },
        },
        required: ['plan_id'],
      },
    },
    {
      name: 'plan_update_task',
      description: 'Update task status (todo/in_progress/blocked/done/cancelled), attach decision notes or commit SHA. Enforces verification evidence when marking a task "done".',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: 'Plan ID.' },
          cwd: { type: 'string', description: 'Project directory to scope lookup.' },
          task_id: { type: 'string', description: 'Task ID to update.' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'done', 'cancelled'] },
          evidence: { type: 'string', description: 'Verification evidence (test output/command result) required when status is "done".' },
          skip_verify: { type: 'boolean', description: 'Allow marking trivial non-code task done without evidence. Default false.' },
          note: { type: 'string', description: 'Optional timestamped note (decision, pitfall, blocker reason).' },
          commit_sha: { type: 'string', description: 'Optional Git commit hash linked to this task.' },
        },
        required: ['plan_id', 'task_id'],
      },
    },
    {
      name: 'plan_checkpoint',
      description: 'Generate a compact handoff snapshot of a plan, or list saved plans (pass "cwd" to list only the current project without cross-project noise).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: 'Plan ID. Omit to list plans.' },
          cwd: { type: 'string', description: 'Project directory to filter/scope plans strictly to this project.' },
        },
      },
    },
  ];

  const handlers = {
    async plan_workflow_guide({ mode = 'full' } = {}) {
      return { ok: true, mode, guide: WORKFLOW_GUIDES[mode] || WORKFLOW_GUIDES.full };
    },

    async plan_create({ plan_id, title, goal, cwd, design_notes = '', overwrite = false, tasks = [] }) {
      const id = plan_id ? sanitizeSlug(plan_id) : `${sanitizeSlug(title)}-${Date.now().toString(36).slice(-4)}`;
      const realCwd = cwd ? safeRealpath(cwd) : null;
      const targetFile = planPathFor(id, realCwd);
      if (!overwrite && fs.existsSync(targetFile)) {
        return {
          ok: false,
          error: `Plan "${id}" already exists in project namespace "${projectNamespace(realCwd)}". Use a different plan_id or pass overwrite=true.`,
        };
      }

      const normalizedTasks = (Array.isArray(tasks) ? tasks : []).map((t, idx) => normalizeTask(t, `T${idx + 1}`));
      const ids = new Set();
      for (const t of normalizedTasks) {
        if (ids.has(t.id)) return { ok: false, error: `Duplicate task id: ${t.id}` };
        ids.add(t.id);
      }
      const cycle = detectCycle(normalizedTasks);
      if (cycle) return { ok: false, error: `Dependency cycle detected: ${cycle.join(' -> ')}` };

      const plan = {
        id,
        project_namespace: projectNamespace(realCwd),
        title: String(title).trim(),
        goal: String(goal).trim(),
        cwd: realCwd,
        design_notes: String(design_notes || ''),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        tasks: normalizedTasks,
      };
      const savedPath = savePlan(plan, targetFile);
      return {
        ok: true,
        plan_id: plan.id,
        project_namespace: plan.project_namespace,
        storage_path: savedPath,
        task_count: plan.tasks.length,
        tasks: plan.tasks.map((t) => ({ id: t.id, title: t.title, depends_on: t.depends_on, status: t.status })),
      };
    },

    async plan_add_tasks({ plan_id, cwd, tasks = [] }) {
      const { plan, file } = loadPlan(plan_id, cwd);
      const existingIds = new Set(plan.tasks.map((t) => t.id));
      let nextNum = plan.tasks.length + 1;
      const added = [];
      for (const raw of Array.isArray(tasks) ? tasks : []) {
        while (existingIds.has(`T${nextNum}`)) nextNum++;
        const task = normalizeTask(raw, `T${nextNum++}`);
        if (existingIds.has(task.id)) return { ok: false, error: `Duplicate task id: ${task.id}` };
        existingIds.add(task.id);
        added.push(task);
      }
      const candidate = [...plan.tasks, ...added];
      const cycle = detectCycle(candidate);
      if (cycle) return { ok: false, error: `Dependency cycle detected: ${cycle.join(' -> ')}` };

      plan.tasks = candidate;
      savePlan(plan, file);
      return { ok: true, plan_id: plan.id, project_namespace: plan.project_namespace, added_count: added.length, total_tasks: plan.tasks.length };
    },

    async plan_next_ready({ plan_id, cwd, limit = 5 }) {
      const { plan } = loadPlan(plan_id, cwd);
      const byId = new Map(plan.tasks.map((t) => [t.id, t]));
      const ready = plan.tasks
        .filter((t) => {
          if (t.status !== 'todo') return false;
          return (t.depends_on || []).every((depId) => {
            const dep = byId.get(depId);
            return !dep || dep.status === 'done' || dep.status === 'cancelled';
          });
        })
        .sort((a, b) => a.priority - b.priority)
        .slice(0, Math.max(1, Number(limit) || 5))
        .map((t) => ({
          id: t.id,
          title: t.title,
          priority: t.priority,
          lineage: buildLineage(t, byId),
          files: t.files,
          acceptance_criteria: t.acceptance_criteria,
          verify_cmd: t.verify_cmd,
        }));

      const counts = { todo: 0, in_progress: 0, blocked: 0, done: 0, cancelled: 0 };
      for (const t of plan.tasks) counts[t.status] = (counts[t.status] || 0) + 1;

      return {
        ok: true,
        plan_id: plan.id,
        project_namespace: plan.project_namespace,
        title: plan.title,
        root_goal: plan.goal,
        counts,
        in_progress: plan.tasks.filter((t) => t.status === 'in_progress').map((t) => ({ id: t.id, title: t.title })),
        ready_tasks: ready,
      };
    },

    async plan_update_task({ plan_id, cwd, task_id, status, evidence, skip_verify = false, note, commit_sha }) {
      const { plan, file } = loadPlan(plan_id, cwd);
      const task = plan.tasks.find((t) => t.id === task_id);
      if (!task) return { ok: false, error: `Task "${task_id}" not found in plan "${plan_id}".` };

      if (status === 'done' && !skip_verify) {
        const effectiveEvidence = (evidence || task.evidence || '').trim();
        if (!effectiveEvidence) {
          return {
            ok: false,
            error:
              'Verification-before-completion guardrail: marking a task "done" requires concrete verification "evidence" (test/build/command result), or set skip_verify=true for trivial non-code items.',
          };
        }
      }

      if (status) task.status = status;
      if (evidence) task.evidence = String(evidence).trim();
      if (commit_sha) task.commit_sha = String(commit_sha).trim();
      if (note) {
        task.notes.push({ at: new Date().toISOString(), text: String(note).trim() });
      }
      task.updated_at = new Date().toISOString();
      savePlan(plan, file);

      return {
        ok: true,
        plan_id: plan.id,
        project_namespace: plan.project_namespace,
        task: {
          id: task.id,
          title: task.title,
          status: task.status,
          evidence: task.evidence,
          commit_sha: task.commit_sha,
          notes_count: task.notes.length,
        },
      };
    },

    async plan_checkpoint({ plan_id, cwd } = {}) {
      if (!plan_id) {
        const files = listAllPlanFiles(cwd);
        const plans = files
          .map((f) => {
            try {
              const p = JSON.parse(fs.readFileSync(f, 'utf8'));
              const done = (p.tasks || []).filter((t) => t.status === 'done').length;
              return {
                id: p.id,
                project_namespace: p.project_namespace || path.basename(path.dirname(f)),
                title: p.title,
                cwd: p.cwd,
                progress: `${done}/${(p.tasks || []).length}`,
                updated_at: p.updated_at,
              };
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        return {
          ok: true,
          scope: cwd ? projectNamespace(cwd) : 'all_projects',
          plans,
        };
      }

      const { plan } = loadPlan(plan_id, cwd);
      const byId = new Map(plan.tasks.map((t) => [t.id, t]));
      const ready = plan.tasks.filter(
        (t) =>
          t.status === 'todo' &&
          (t.depends_on || []).every((d) => !byId.has(d) || byId.get(d).status === 'done' || byId.get(d).status === 'cancelled')
      );
      const allFiles = [...new Set(plan.tasks.flatMap((t) => t.files || []))];
      const recentNotes = plan.tasks
        .flatMap((t) => (t.notes || []).map((n) => ({ task_id: t.id, at: n.at, text: n.text })))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, 10);

      return {
        ok: true,
        plan_id: plan.id,
        project_namespace: plan.project_namespace,
        title: plan.title,
        goal: plan.goal,
        cwd: plan.cwd,
        design_notes: plan.design_notes,
        updated_at: plan.updated_at,
        completed: plan.tasks.filter((t) => t.status === 'done').map((t) => ({ id: t.id, title: t.title, commit_sha: t.commit_sha })),
        in_progress: plan.tasks.filter((t) => t.status === 'in_progress').map((t) => ({ id: t.id, title: t.title })),
        blocked: plan.tasks.filter((t) => t.status === 'blocked').map((t) => ({ id: t.id, title: t.title, last_note: t.notes?.at(-1)?.text || null })),
        ready_next: ready.map((t) => ({ id: t.id, title: t.title, verify_cmd: t.verify_cmd })),
        key_files: allFiles.slice(0, 30),
        recent_notes: recentNotes,
      };
    },
  };

  return { tools, handlers };
}
