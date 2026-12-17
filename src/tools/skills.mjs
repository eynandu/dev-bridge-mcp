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
      acc.push(path.relative(baseDir, full));
    }
  }
  return acc;
}

function resolveSkillsRoot(overrideDir, config) {
  if (!overrideDir) return config.skillsDir;
  const resolved = safeRealpath(overrideDir);
  if (resolved === config.skillsDir || resolved.startsWith(config.skillsDir + path.sep)) {
    return resolved;
  }
  return assertWorkspaceAllowed(overrideDir, config);
}

function resolveSkillFolder(skillName, skillsRoot) {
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

export function createSkillsModule(config) {
  const tools = [
    {
      name: 'skills_list',
      description: 'List local global agent skills installed in ~/.agents/skills (or configured --skills-dir), supporting symlinks and optional keyword filtering.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional keyword to filter skills by name or description.' },
          skills_dir: { type: 'string', description: 'Optional override directory (defaults to configured skillsDir, e.g. ~/.agents/skills).' },
        },
      },
    },
    {
      name: 'skills_read',
      description: 'Load full SKILL.md instructions and bundled resource file list for a specific local skill.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          skill_name: { type: 'string', description: 'Skill folder name or frontmatter name.' },
          skills_dir: { type: 'string', description: 'Optional override skills directory.' },
        },
        required: ['skill_name'],
      },
    },
    {
      name: 'skills_read_resource',
      description: 'Read a specific bundled resource file (e.g. references/*, scripts/*) inside a local skill folder.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          skill_name: { type: 'string', description: 'Skill folder name or frontmatter name.' },
          relative_path: { type: 'string', description: 'Relative path inside the skill folder (e.g. "references/guide.md").' },
          skills_dir: { type: 'string', description: 'Optional override skills directory.' },
        },
        required: ['skill_name', 'relative_path'],
      },
    },
  ];

  const handlers = {
    async skills_list({ query, skills_dir } = {}) {
      const root = resolveSkillsRoot(skills_dir, config);
      if (!fs.existsSync(root)) {
        return { ok: true, skills_dir: root, exists: false, count: 0, skills: [] };
      }

      const q = query ? String(query).trim().toLowerCase() : '';
      const skills = [];
      for (const entryName of fs.readdirSync(root)) {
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
        const item = {
          folder: entryName,
          name: meta.name || entryName,
          description: meta.description || '',
          file_count: listFilesRecursive(fullDir).length,
          path: fullDir,
        };
        if (q && !item.name.toLowerCase().includes(q) && !item.folder.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) {
          continue;
        }
        skills.push(item);
      }

      skills.sort((a, b) => a.name.localeCompare(b.name));
      return { ok: true, skills_dir: root, exists: true, count: skills.length, skills };
    },

    async skills_read({ skill_name, skills_dir } = {}) {
      const root = resolveSkillsRoot(skills_dir, config);
      const folder = resolveSkillFolder(skill_name, root);
      if (!folder) {
        return { ok: false, error: `Skill "${skill_name}" not found in ${root}` };
      }
      const skillMdPath = path.join(folder, 'SKILL.md');
      const content = fs.readFileSync(skillMdPath, 'utf8');
      const meta = parseFrontmatter(content);
      const bundled = listFilesRecursive(folder).filter((f) => f !== 'SKILL.md');
      return {
        ok: true,
        name: meta.name || path.basename(folder),
        description: meta.description || '',
        folder,
        bundled_files: bundled,
        content,
      };
    },

    async skills_read_resource({ skill_name, relative_path, skills_dir } = {}) {
      const root = resolveSkillsRoot(skills_dir, config);
      const folder = resolveSkillFolder(skill_name, root);
      if (!folder) {
        return { ok: false, error: `Skill "${skill_name}" not found in ${root}` };
      }
      const realFolder = fs.realpathSync(folder);
      const target = path.resolve(realFolder, String(relative_path || ''));
      if (!target.startsWith(realFolder + path.sep)) {
        return { ok: false, error: 'Safety guardrail: path traversal blocked.' };
      }
      if (!fs.existsSync(target)) {
        return { ok: false, error: `Resource not found: ${relative_path}` };
      }
      const realTarget = fs.realpathSync(target);
      if (!realTarget.startsWith(realFolder + path.sep)) {
        return { ok: false, error: 'Safety guardrail: symlink escape blocked.' };
      }
      const content = fs.readFileSync(realTarget, 'utf8');
      return {
        ok: true,
        skill_name,
        relative_path,
        bytes: Buffer.byteLength(content, 'utf8'),
        content,
      };
    },
  };

  return { tools, handlers };
}
