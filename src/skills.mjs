import { lstatSync, readFileSync } from 'node:fs';
import { digest } from './snapshot.mjs';
import { roles, selectStages, workflows } from './workflows.mjs';

const root = new URL('../skills/', import.meta.url);
const catalog = [
  { id: 'commerce-project-discovery', automatic: true, roles: ['orchestrator', 'technical-architect'] },
  { id: 'commerce-development', automatic: true, roles: ['developer'], stage: 'implement' },
  { id: 'magento-module-style', automatic: false, roles: ['developer'], stage: 'implement' },
  { id: 'commerce-security-review', automatic: true, roles: ['security'] },
  { id: 'commerce-performance-triage', automatic: false, roles: ['technical-architect', 'developer'] },
  { id: 'commerce-integration-discovery', automatic: true,
    roles: ['orchestrator', 'technical-architect', 'business-analyst', 'project-manager', 'qa', 'developer'] },
];
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const compatible = (entry, role, stage) => entry.roles.includes(role) && (!entry.stage || entry.stage === stage);

function loadSkill(entry) {
  const directory = new URL(`${entry.id}/`, root);
  const target = new URL('SKILL.md', directory);
  for (const location of [root, directory]) {
    const stat = lstatSync(location);
    requireValue(stat.isDirectory() && !stat.isSymbolicLink(), 'Built-in skill directories must be regular directories.');
  }
  const stat = lstatSync(target);
  requireValue(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 32 * 1024, 'Built-in skills must be bounded regular files.');
  const bytes = readFileSync(target);
  const content = bytes.toString('utf8');
  requireValue(Buffer.from(content).equals(bytes) && !content.includes('\0'), 'Built-in skills require lossless UTF-8 text.');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(content);
  requireValue(match, `Invalid built-in skill frontmatter: ${entry.id}`);
  const metadata = {};
  for (const line of match[1].split('\n')) {
    const field = /^(name|description): (\S.*)$/.exec(line);
    requireValue(field && !Object.hasOwn(metadata, field[1]), `Unsupported or duplicate skill metadata: ${entry.id}`);
    metadata[field[1]] = field[2].trim();
  }
  requireValue(metadata.name === entry.id && typeof metadata.description === 'string' && metadata.description.length > 0
    && match[2].trim(), `Missing or inconsistent built-in skill metadata: ${entry.id}`);
  return { id: entry.id, name: metadata.name, description: metadata.description,
    path: `skills/${entry.id}/SKILL.md`, revision: digest(bytes), content };
}

export function skillCatalog() {
  return catalog.map((entry) => {
    const { content, ...metadata } = loadSkill(entry);
    return metadata;
  });
}

export function validateSkillSelection(config) {
  if (config.skills === undefined) return config;
  requireValue(Array.isArray(config.skills) && config.skills.every((id) => typeof id === 'string'), 'Skills must be an array of built-in skill IDs.');
  requireValue(new Set(config.skills).size === config.skills.length, 'Selected skill IDs must be unique.');
  const selected = config.skills.map((id) => {
    const entry = catalog.find((candidate) => candidate.id === id);
    requireValue(entry, `Unknown built-in skill: ${id}`);
    return entry;
  });
  requireValue(!selected.length || config.domain === 'adobe-commerce', 'Commerce skills require the adobe-commerce domain.');
  if (config.workflow !== undefined && selected.length) {
    requireValue(Object.hasOwn(workflows, config.workflow), 'Cannot select skills for an unsupported workflow.');
    const stages = selectStages({ ...config, security: config.security ?? { assessment: 'not-required', areas: [] } });
    for (const entry of selected) requireValue(stages.some(({ id, role }) => compatible(entry, role, id)),
      `Skill ${entry.id} is incompatible with the selected workflow roles and stages.`);
  }
  return config;
}

export function resolveSkills(domain, role, config = {}) {
  requireValue(['generic', 'adobe-commerce'].includes(domain), 'Unknown skill domain.');
  requireValue(roles.includes(role), 'Unknown skill role.');
  validateSkillSelection({ ...config, domain });
  if (domain === 'generic') return [];
  return catalog.filter((entry) => compatible(entry, role, config.stage)
    && (entry.automatic || config.skills?.includes(entry.id))).map(loadSkill);
}
