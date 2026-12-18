import fs from 'node:fs';
import path from 'node:path';
import { assertWorkspaceAllowed, safeRealpath } from '../config.mjs';

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key) meta[key] = val;
  }
  return meta;
}

function isSameOrSubPath(target, base) {
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
  return normTarget === normBase || normTarget.startsWith(normBase + path.sep);
}

function listFilesRecursive(baseDir, currentDir = baseDir, acc = []) {
  if (!fs.existsSync(currentDir)) return acc;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(currentDir, entry.name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      listFilesRecursive(baseDir, full, acc);
    } else {
      acc.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

function getConfiguredSkillsDirs(config) {
  if (Array.isArray(config.skillsDirs) && config.skillsDirs.length > 0) {
    return config.skillsDirs;
  }
  return config.skillsDir ? [config.skillsDir] : [];
}

function resolveSkillsRoots(overrideDir, config) {
  const configured = getConfiguredSkillsDirs(config);
  if (!overrideDir) return configured;
  const rawList = String(overrideDir)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const roots = rawList.map((dir) => {
    const resolved = safeRealpath(dir);
    const insideConfigured = configured.some((base) => isSameOrSubPath(resolved, base));
    if (insideConfigured) return resolved;
    return assertWorkspaceAllowed(dir, config);
  });
  return [...new Set(roots)];
}

function resolveSkillInRoot(skillName, skillsRoot) {
  if (!skillName || !fs.existsSync(skillsRoot)) return null;
  const rawName = String(skillName).trim();
  if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..')) {
    return null;
  }
  const direct = path.join(skillsRoot, rawName);
  try {
    if (fs.existsSync(direct) && fs.statSync(direct).isDirectory() && fs.existsSync(path.join(direct, 'SKILL.md'))) {
      return direct;
    }
  } catch {
    // fall through
  }

  const targetLower = rawName.toLowerCase();
  for (const name of fs.readdirSync(skillsRoot)) {
    if (name.startsWith('.')) continue;
    const candidate = path.join(skillsRoot, name);
    try {
      if (!fs.statSync(candidate).isDirectory()) continue;
      const skillMd = path.join(candidate, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      const meta = parseFrontmatter(fs.readFileSync(skillMd, 'utf8'));
      if (name.toLowerCase() === targetLower || (meta.name && meta.name.toLowerCase() === targetLower)) {
        return candidate;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function resolveSkillAcrossRoots(skillName, roots) {
  for (const root of roots) {
    const folder = resolveSkillInRoot(skillName, root);
    if (folder) {
      return { folder, sourceDir: root };
    }
  }
  return null;
}

export function createSkillsModule(config) {
  const tools = [
    {
      name: 'skills_list',
      description: 'List local global agent skills across ~/.agents/skills, ~/.codex/skills, ~/.claude/skills, ~/.gemini/skills, ~/.grok/skills (with ~/.agents/skills taking priority on duplicates), supporting symlinks and optional keyword filtering.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional keyword to filter skills by name or description.' },
          skills_dir: { type: 'string', description: 'Optional override directory (or comma-separated directories in priority order).' },
        },
      },
    },
    {
      name: 'skills_read',
      description: 'Load full SKILL.md instructions and bundled resource file list for a specific local skill (resolving duplicates by directory priority, ~/.agents/skills first).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          skill_name: { type: 'string', description: 'Skill folder name or frontmatter name.' },
          skills_dir: { type: 'string', description: 'Optional override skills directory (or comma-separated directories).' },
        },
        required: ['skill_name'],
      },
    },
    {
      name: 'skills_read_resource',
      description: 'Read a specific bundled resource file (e.g. references/*, scripts/*) inside a local skill folder (resolving duplicates by directory priority, ~/.agents/skills first).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          skill_name: { type: 'string', description: 'Skill folder name or frontmatter name.' },
          relative_path: { type: 'string', description: 'Relative path inside the skill folder (e.g. "references/guide.md").' },
          skills_dir: { type: 'string', description: 'Optional override skills directory (or comma-separated directories).' },
        },
        required: ['skill_name', 'relative_path'],
      },
    },
  ];

  const handlers = {
    async skills_list({ query, skills_dir } = {}) {
      const roots = resolveSkillsRoots(skills_dir, config);
      const dirsStatus = roots.map((dir) => ({ path: dir, exists: fs.existsSync(dir) }));
      const anyExists = dirsStatus.some((d) => d.exists);
      if (!anyExists) {
        return {
          ok: true,
          skills_dir: roots[0] || null,
          skills_dirs: dirsStatus,
          exists: false,
          count: 0,
          skills: [],
        };
      }

      const q = query ? String(query).trim().toLowerCase() : '';
      const seenByKey = new Map();
      const skills = [];

      for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        let entries;
        try {
          entries = fs.readdirSync(root);
        } catch {
          continue;
        }
        for (const entryName of entries) {
          if (entryName.startsWith('.')) continue;
          const fullDir = path.join(root, entryName);
          let stat;
          try {
            stat = fs.statSync(fullDir);
          } catch {
            continue;
          }
          if (!stat.isDirectory()) continue;
          const skillMdPath = path.join(fullDir, 'SKILL.md');
          if (!fs.existsSync(skillMdPath)) continue;
          const meta = parseFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
          const name = meta.name || entryName;
          const nameKey = name.toLowerCase();
          const folderKey = entryName.toLowerCase();

          const existing = seenByKey.get(nameKey) || seenByKey.get(folderKey);
          if (existing) {
            if (!existing.shadowed_paths) existing.shadowed_paths = [];
            existing.shadowed_paths.push(fullDir);
            continue;
          }

          const item = {
            folder: entryName,
            name,
            description: meta.description || '',
            file_count: listFilesRecursive(fullDir).length,
            source_dir: root,
            path: fullDir,
          };
          seenByKey.set(nameKey, item);
          seenByKey.set(folderKey, item);
          skills.push(item);
        }
      }

      const filtered = q
        ? skills.filter(
            (item) =>
              item.name.toLowerCase().includes(q) ||
              item.folder.toLowerCase().includes(q) ||
              item.description.toLowerCase().includes(q)
          )
        : skills;

      filtered.sort((a, b) => a.name.localeCompare(b.name));
      return {
        ok: true,
        skills_dir: roots[0] || null,
        skills_dirs: dirsStatus,
        exists: true,
        count: filtered.length,
        skills: filtered,
      };
    },

    async skills_read({ skill_name, skills_dir } = {}) {
      const roots = resolveSkillsRoots(skills_dir, config);
      const found = resolveSkillAcrossRoots(skill_name, roots);
      if (!found) {
        return { ok: false, error: `Skill "${skill_name}" not found in [${roots.join(', ')}]` };
      }
      const { folder, sourceDir } = found;
      const skillMdPath = path.join(folder, 'SKILL.md');
      const content = fs.readFileSync(skillMdPath, 'utf8');
      const meta = parseFrontmatter(content);
      const bundled = listFilesRecursive(folder).filter((f) => f !== 'SKILL.md');
      return {
        ok: true,
        name: meta.name || path.basename(folder),
        description: meta.description || '',
        source_dir: sourceDir,
        folder,
        bundled_files: bundled,
        content,
      };
    },

    async skills_read_resource({ skill_name, relative_path, skills_dir } = {}) {
      const roots = resolveSkillsRoots(skills_dir, config);
      const found = resolveSkillAcrossRoots(skill_name, roots);
      if (!found) {
        return { ok: false, error: `Skill "${skill_name}" not found in [${roots.join(', ')}]` };
      }
      const { folder, sourceDir } = found;
      const realFolder = fs.realpathSync(folder);
      const target = path.resolve(realFolder, String(relative_path || ''));
      const normRealFolder = process.platform === 'win32' ? realFolder.toLowerCase() : realFolder;
      const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
      if (!normTarget.startsWith(normRealFolder + path.sep)) {
        return { ok: false, error: 'Safety guardrail: path traversal blocked.' };
      }
      if (!fs.existsSync(target)) {
        return { ok: false, error: `Resource not found: ${relative_path}` };
      }
      const realTarget = fs.realpathSync(target);
      const normRealTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
      if (!normRealTarget.startsWith(normRealFolder + path.sep)) {
        return { ok: false, error: 'Safety guardrail: symlink escape blocked.' };
      }
      const content = fs.readFileSync(realTarget, 'utf8');
      return {
        ok: true,
        skill_name,
        source_dir: sourceDir,
        relative_path,
        bytes: Buffer.byteLength(content, 'utf8'),
        content,
      };
    },
  };

  return { tools, handlers };
}
