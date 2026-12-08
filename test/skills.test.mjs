import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digest } from '../src/snapshot.mjs';
import { resolveSkills, skillCatalog, validateSkillSelection } from '../src/skills.mjs';

const selected = (role, stage, skills = []) => resolveSkills('adobe-commerce', role, { stage, skills }).map(({ id }) => id);

test('built-in catalog is content-bound, metadata-only, and independent of caller mutation', () => {
  const metadata = skillCatalog();
  assert.equal(metadata.length, 6);
  assert.equal(new Set(metadata.map(({ id }) => id)).size, 6);
  for (const entry of metadata) {
    assert.deepEqual(Object.keys(entry), ['id', 'name', 'description', 'path', 'revision']);
    assert.equal(entry.revision, digest(readFileSync(new URL(`../${entry.path}`, import.meta.url))));
    assert.equal(entry.name, entry.id);
    assert.equal(typeof entry.description, 'string');
  }
  metadata[0].revision = 'changed';
  assert.notEqual(skillCatalog()[0].revision, 'changed');
});

test('default skills follow domain, role, and exact implementation stage', () => {
  assert.deepEqual(resolveSkills('generic', 'developer', { stage: 'implement' }), []);
  assert.deepEqual(selected('orchestrator', 'profile'), ['commerce-project-discovery', 'commerce-integration-discovery']);
  assert.deepEqual(selected('technical-architect', 'design'), ['commerce-project-discovery', 'commerce-integration-discovery']);
  assert.deepEqual(selected('developer', 'implement'), ['commerce-development', 'commerce-integration-discovery']);
  assert.deepEqual(selected('developer', 'investigate'), ['commerce-integration-discovery']);
  assert.deepEqual(selected('developer'), ['commerce-integration-discovery']);
  assert.deepEqual(selected('security', 'security'), ['commerce-security-review']);
  for (const role of ['business-analyst', 'project-manager', 'qa']) assert.deepEqual(selected(role, 'implement'), ['commerce-integration-discovery']);
  assert.deepEqual(selected('code-reviewer', 'review'), []);
});

test('explicit optional skills stay role-bound and resolve in stable catalog order', () => {
  const skills = ['commerce-performance-triage', 'magento-module-style'];
  assert.deepEqual(selected('developer', 'implement', skills), ['commerce-development', 'magento-module-style', 'commerce-performance-triage', 'commerce-integration-discovery']);
  assert.deepEqual(selected('developer', 'investigate', skills), ['commerce-performance-triage', 'commerce-integration-discovery']);
  assert.deepEqual(selected('technical-architect', 'design', skills), ['commerce-project-discovery', 'commerce-performance-triage', 'commerce-integration-discovery']);
  assert.deepEqual(selected('code-reviewer', 'review', skills), []);
  const record = resolveSkills('adobe-commerce', 'developer', { stage: 'implement', skills })[1];
  assert.match(record.content, /^---\nname: magento-module-style\n/);
  assert.equal(record.revision, digest(record.content));
  record.content = 'changed';
  assert.notEqual(resolveSkills('adobe-commerce', 'developer', { stage: 'implement', skills })[1].content, 'changed');
});

test('skill validation rejects malformed, unknown, duplicate, and incompatible selections', () => {
  const config = { domain: 'adobe-commerce', workflow: 'feature' };
  assert.equal(validateSkillSelection(config), config);
  for (const skills of [null, 'magento-module-style', [null], ['unknown'], ['../commerce-development'], ['commerce-development', 'commerce-development']]) {
    assert.throws(() => validateSkillSelection({ ...config, skills }), /Skills|Unknown|unique/);
  }
  assert.throws(() => validateSkillSelection({ domain: 'generic', skills: ['commerce-development'] }), /adobe-commerce domain/);
  for (const workflow of ['planning', 'review', 'investigate']) {
    assert.throws(() => validateSkillSelection({ ...config, workflow, skills: ['magento-module-style'] }), /incompatible/);
  }
  assert.throws(() => validateSkillSelection({ ...config, workflow: 'review', skills: ['commerce-performance-triage'] }), /incompatible/);
  assert.throws(() => validateSkillSelection({ ...config, skills: ['commerce-security-review'] }), /incompatible/);
  assert.doesNotThrow(() => validateSkillSelection({ ...config, skills: ['commerce-security-review'], security: { assessment: 'required', areas: [] } }));
  assert.doesNotThrow(() => validateSkillSelection({ ...config, skills: ['magento-module-style', 'commerce-performance-triage'] }));
  assert.throws(() => resolveSkills('unknown', 'developer'), /domain/);
  assert.throws(() => resolveSkills('adobe-commerce', 'unknown'), /role/);
});

test('integration discovery is automatic only in Commerce and does not activate reviewer or security skills', () => {
  const id = 'commerce-integration-discovery';
  for (const [role, stage] of [['orchestrator', 'profile'], ['technical-architect', 'design'], ['business-analyst', 'requirements'],
    ['project-manager', 'backlog'], ['developer', 'implement'], ['qa', 'validate']]) {
    assert.ok(selected(role, stage).includes(id));
    assert.deepEqual(resolveSkills('generic', role, { stage }), []);
  }
  for (const role of ['code-reviewer', 'security']) assert.equal(selected(role, 'review', [id]).includes(id), false);
  assert.doesNotThrow(() => validateSkillSelection({ domain: 'adobe-commerce', workflow: 'planning', skills: [id] }));
  assert.throws(() => validateSkillSelection({ domain: 'generic', workflow: 'planning', skills: [id] }), /adobe-commerce domain/);
});
