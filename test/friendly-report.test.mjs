import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { presentReport, renderReport, renderSummary } from '../src/friendly-report.mjs';
import { digest, stateDirectory } from '../src/snapshot.mjs';

function fixture(t) {
  const repository = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-report-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repository]);
  const runId = randomUUID(), savedRun = path.join(stateDirectory(repository), runId);
  mkdirSync(savedRun, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(repository, 'source.txt'), 'Original source.\n');
  writeFileSync(path.join(savedRun, 'state.json'), '{"unchanged":true}\n');
  return { runId, createdAt: '2026-12-07T12:00:00Z', repository, savedRun, platform: 'codex', snapshotCurrent: true,
    executionStatus: 'completed', qualityOutcome: 'limited', budget: { usedTaskDispatches: 2 },
    usage: { reportedTasks: 2, inputTokens: 40, outputTokens: 10 },
    results: [{ stage: 'profile', outcome: 'delivered', artifacts: [{ type: 'project-profile', content: 'Bounded source analysis.' }],
      findings: [], questions: ['Who owns the integration?'], limitations: ['No Commerce runtime is supplied.'] }] };
}

function show(record, mode = 'auto') {
  let output = '';
  return { ...presentReport(record, { mode, write: (text) => { output += text; } }), output };
}

const exportPath = (record) => path.join(record.savedRun, `report-${digest(renderReport(record))}.md`);
const artifact = (record, content) => { record.results[0].artifacts[0].content = content; return record; };
const assertOriginals = (record) => {
  assert.equal(readFileSync(path.join(record.repository, 'source.txt'), 'utf8'), 'Original source.\n');
  assert.equal(readFileSync(path.join(record.savedRun, 'state.json'), 'utf8'), '{"unchanged":true}\n');
};

test('summary uses shared usage formatting for complete, partial, unavailable, and reported zero usage', (t) => {
  const record = fixture(t);
  assert.match(renderSummary(record), /40 input \+ 10 output = 50 total \(2\/2 turns reported\)/);
  record.usage.reportedTasks = 1;
  assert.match(renderSummary(record), /partial; 1\/2 turns reported/);
  record.usage = { reportedTasks: 0, inputTokens: 0, outputTokens: 0 };
  assert.match(renderSummary(record), /unavailable \(0\/2 turns reported\)/);
  record.usage = null;
  assert.match(renderSummary(record), /unavailable \(0\/2 turns reported\)/);
  record.usage = { reportedTasks: 2, inputTokens: 0, outputTokens: 0 };
  assert.match(renderSummary(record), /0 input \+ 0 output = 0 total \(2\/2 turns reported\)/);
});

test('completed discovery highlights unresolved prerequisites and preserves blocked worker outcomes', (t) => {
  const record = fixture(t);
  record.qualityOutcome = 'findings';
  record.results[0].stage = 'design';
  record.results[0].outcome = 'blocked';
  const body = renderReport(record);
  assert.match(body, /Status: completed \| quality: findings/);
  assert.match(body, /Open prerequisites: Technical design/);
  assert.match(body, /implementation readiness remains unresolved/);
  assert.match(body, /Outcome: blocked/);
  assert.match(body, /Question: Who owns the integration/);
  record.executionStatus = 'blocked';
  assert.doesNotMatch(renderSummary(record), /Discovery analysis completed/);
});

test('small reports show all artifacts, findings, citations, questions, and limitations without writing files', (t) => {
  const record = fixture(t);
  record.applicationStatus = 'ready';
  record.error = 'Stopped for missing evidence.';
  record.candidate = { changedPaths: ['source.txt'] };
  record.results[0].findings = [{ severity: 'high', message: 'Order export may repeat.', evidence: [{ path: 'source.txt', line: 1, hash: 'a'.repeat(64) }] }];
  const rendered = show(record);
  assert.equal(rendered.destination, 'terminal');
  assert.equal(rendered.bytes, Buffer.byteLength(rendered.output));
  assert.match(rendered.output, /# AgenticCommerce workflow report/);
  assert.match(rendered.output, /Bounded source analysis/);
  assert.match(rendered.output, /Finding \(high\): Order export may repeat/);
  assert.match(rendered.output, /"source.txt":1 \| sha256 a{64}/);
  assert.match(rendered.output, /Question: Who owns the integration/);
  assert.match(rendered.output, /Limit: No Commerce runtime is supplied/);
  assert.match(rendered.output, /Application: ready/);
  assert.match(rendered.output, /Stopped: Stopped for missing evidence/);
  assert.match(rendered.output, /Proposed files: "source.txt"/);
  assert.deepEqual(readdirSync(record.savedRun), ['state.json']);
  assertOriginals(record);
});

test('integration report keeps implementation, reported access, runtime, unknowns, and original citations separate', (t) => {
  const record = fixture(t), citation = { path: 'notes.md', line: 3, hash: 'b'.repeat(64) };
  const register = { version: 1, coverage: { paths: ['notes.md'], limitations: ['Only sanitized ERP notes were supplied.'] },
    integrations: [{ id: 'erp', name: 'Example ERP', category: 'erp', internalOwner: null, vendorOwner: 'Vendor support',
      documentation: ['Contract v2'], evidence: [citation],
      flows: [{ id: 'orders', name: 'Order export', source: 'Commerce', target: 'ERP', sourceOfTruth: 'Commerce',
        implementation: 'partial', contractStatus: 'documented', contractReferences: ['Order contract'], mappingStatus: 'partial',
        mappingReferences: ['Order map'], acceptanceCriteria: ['Exactly one acknowledgement'], evidence: [citation] }],
      environments: [{ name: 'sandbox', access: { status: 'requested', checkedAt: '2026-12-01', authenticationMethod: 'OAuth',
        permissions: ['order.write'], networkRequirements: ['VPN'], credentialReference: 'ERP_SANDBOX', requestOwner: 'Platform team', evidence: [citation] },
        runtime: { status: 'reported-failed', checkedAt: '2026-12-02T14:30:00Z', flows: ['orders'], evidence: [citation] } }],
      nextActions: [{ description: 'Confirm acknowledgement mapping.', owner: null, blocking: true }], unknowns: ['Inventory flow not observed.'] }],
    unknowns: ['Production access is unknown.'] };
  record.results[0].artifacts.push({ type: 'integration-register', content: JSON.stringify(register) });
  record.snapshotCurrent = false;
  const body = renderReport(record);
  for (const phrase of ['Historical evidence', 'supplied evidence only', 'original supplied source', 'Covered source:', 'Only sanitized ERP notes',
    'Implementation: partial; contract: documented; mapping: partial', 'Source of truth: Commerce', 'Contract reference: Order contract',
    'Mapping reference: Order map', 'Acceptance: Exactly one acknowledgement', 'Access: requested (reported 2026-12-01)',
    'Runtime: reported-failed (reported 2026-12-02T14:30:00Z)', 'Reported tested flows: orders', 'Authentication method: OAuth',
    'Credential reference: ERP_SANDBOX (logical reference only)', 'Access request owner: Platform team', 'Permission: order.write',
    'Network requirement: VPN', 'Blocker: Confirm acknowledgement mapping. | owner: unassigned', 'Unknown: Inventory flow not observed.',
    'Unknown: Production access is unknown.', `"notes.md":3 | sha256 ${citation.hash}`]) assert.ok(body.includes(phrase), phrase);
});

test('automatic output enforces the exact 6000 UTF-8 byte boundary', (t) => {
  const record = artifact(fixture(t), '');
  const fixed = Buffer.byteLength(renderReport(record));
  assert.ok(fixed < 6000);
  artifact(record, 'x'.repeat(6000 - fixed));
  assert.equal(Buffer.byteLength(renderReport(record)), 6000);
  assert.equal(show(record).destination, 'terminal');
  record.results[0].artifacts[0].content += 'x';
  const rendered = show(record);
  assert.equal(rendered.destination, 'file');
  assert.equal(rendered.bytes, 6001);
  assert.equal(readFileSync(rendered.file, 'utf8'), renderReport(record));
  assert.match(rendered.output, /Full report saved: "/);
  assert.ok(rendered.output.includes(JSON.stringify(rendered.file)));
  assert.match(rendered.output, /commerce report --output terminal/);
  assert.ok(rendered.output.includes(`--repo '${record.repository}' --run ${record.runId}`), 'The follow-up command stays bound to this checkout and saved run');
  artifact(record, '界'.repeat(1900));
  assert.ok(renderReport(record).length < 6000);
  assert.ok(Buffer.byteLength(renderReport(record)) > 6000);
  assert.equal(show(record).destination, 'file', 'multibyte output is measured in UTF-8 bytes');
});

test('automatic output enforces the exact 100 displayed line boundary independently of bytes', (t) => {
  const record = artifact(fixture(t), '');
  const fixed = renderReport(record).replace(/\n$/, '').split('\n').length;
  artifact(record, '\n'.repeat(100 - fixed));
  assert.equal(renderReport(record).replace(/\n$/, '').split('\n').length, 100);
  assert.ok(Buffer.byteLength(renderReport(record)) < 6000);
  assert.equal(show(record).destination, 'terminal');
  record.results[0].artifacts[0].content += '\n';
  assert.equal(show(record).destination, 'file');
});

test('forced file output is private, immutable, reproducible, and does not touch source or evidence', (t) => {
  const record = fixture(t), first = show(record, 'file');
  assert.equal(first.destination, 'file');
  assert.equal(first.file, exportPath(record));
  assert.equal(lstatSync(first.file).mode & 0o777, 0o600);
  const before = lstatSync(first.file);
  const second = show(record, 'file');
  assert.equal(second.file, first.file);
  assert.equal(lstatSync(first.file).ino, before.ino);
  assert.equal(lstatSync(first.file).mtimeMs, before.mtimeMs);
  assert.equal(readFileSync(first.file, 'utf8'), renderReport(record));
  assertOriginals(record);
});

test('forced terminal output prints large reports without creating an export', (t) => {
  const record = artifact(fixture(t), 'Large analysis.\n'.repeat(300));
  const rendered = show(record, 'terminal');
  assert.equal(rendered.destination, 'terminal');
  assert.equal(rendered.output, renderReport(record));
  assert.equal(existsSync(exportPath(record)), false);
  assert.throws(() => show(record, 'elsewhere'), /auto, terminal, or file/);
  assertOriginals(record);
});

test('existing changed report is rejected without overwriting it or saved evidence', (t) => {
  const record = fixture(t), destination = exportPath(record);
  writeFileSync(destination, 'Existing different contents.\n', { mode: 0o600 });
  assert.throws(() => show(record, 'file'), /differs.*not overwritten/);
  assert.equal(readFileSync(destination, 'utf8'), 'Existing different contents.\n');
  assertOriginals(record);
});

test('symlink and hardlink destinations cannot redirect a report into source', (t) => {
  const symlinkRecord = fixture(t), symlinkDestination = exportPath(symlinkRecord);
  symlinkSync(path.join(symlinkRecord.repository, 'source.txt'), symlinkDestination);
  assert.throws(() => show(symlinkRecord, 'file'), /private bounded regular file/);
  assertOriginals(symlinkRecord);
  const hardlinkRecord = fixture(t), hardlinkDestination = exportPath(hardlinkRecord);
  linkSync(path.join(hardlinkRecord.repository, 'source.txt'), hardlinkDestination);
  assert.throws(() => show(hardlinkRecord, 'file'), /private bounded regular file/);
  assertOriginals(hardlinkRecord);
});

test('exports reject symlink parents and destinations outside the original saved-run metadata', (t) => {
  const record = fixture(t), original = record.savedRun;
  const alias = path.join(record.repository, 'alias');
  symlinkSync(path.dirname(original), alias, 'dir');
  record.savedRun = path.join(alias, record.runId);
  assert.throws(() => show(record, 'file'), /without symlinks/);
  const outside = path.join(record.repository, record.runId);
  mkdirSync(outside);
  record.savedRun = outside;
  assert.throws(() => show(record, 'file'), /original saved-run Git metadata/);
  assert.deepEqual(readdirSync(outside), []);
  record.savedRun = original;
  assertOriginals(record);
});

test('terminal controls are stripped from summaries and exported artifact contents', (t) => {
  const record = artifact(fixture(t), 'Before\u001b[31mred\u001b[0m\u0000\u0007\u009bAfter\nNext\tcolumn');
  record.results[0].questions = ['Question\u001b]0;changed title\u0007?'];
  record.error = 'Failure\r\u0008\u001b[2Jmessage';
  const body = renderReport(record);
  assert.doesNotMatch(body, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.match(body, /Before red|Beforered/);
  assert.match(body, /Next\tcolumn/);
  assert.doesNotMatch(renderSummary(record), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  const exported = show(record, 'file');
  assert.equal(readFileSync(exported.file, 'utf8'), body);
  assertOriginals(record);
});

test('quoted paths preserve escaped control characters without changing their actual spelling', (t) => {
  const record = fixture(t);
  record.repository = '/example/with\u001bcontrol\u009bpath';
  const summary = renderSummary(record);
  assert.ok(summary.includes('Checkout: "/example/with\\u001bcontrol\\u009bpath"'));
  assert.doesNotMatch(summary, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
});
