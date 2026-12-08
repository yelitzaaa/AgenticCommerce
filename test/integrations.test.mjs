import assert from 'node:assert/strict';
import test from 'node:test';
import { integrationRegisterSchema, integrationSummary, parseIntegrationRegister, validateIntegrationRegister } from '../src/integrations.mjs';
import { digest } from '../src/snapshot.mjs';

function fixture() {
  const files = [
    { path: 'docs/integrations.md', content: '# ERP integration\nOrders flow from Commerce to ERP.\nSandbox access observation.\nHistorical sandbox flow report.\n' },
    { path: 'app/code/Example/Erp/Export.php', content: '<?php\n// Synthetic scoped implementation evidence.\n' },
  ].map((file) => ({ ...file, hash: digest(file.content), lines: file.content.replace(/\n$/, '').split('\n').length }));
  const input = { context: { files, revision: digest(JSON.stringify(files)) } };
  const cite = (line = 1) => ({ path: files[0].path, hash: files[0].hash, line });
  const register = { version: 1, coverage: { paths: files.map((file) => file.path),
    limitations: ['Only the supplied files were examined; no external access or runtime checks were performed.'] },
  integrations: [{ id: 'erp', name: 'Example ERP', category: 'ERP', internalOwner: null, vendorOwner: null,
    documentation: ['docs/integrations.md'], flows: [{ id: 'order-export', name: 'Order export', source: 'Adobe Commerce', target: 'Example ERP',
      sourceOfTruth: null, implementation: 'unknown', contractStatus: 'unknown', contractReferences: [], mappingStatus: 'unknown',
      mappingReferences: [], acceptanceCriteria: [], evidence: [] }],
    environments: [{ name: 'sandbox', access: { status: 'unknown', checkedAt: null, authenticationMethod: null, permissions: [],
      networkRequirements: [], credentialReference: null, requestOwner: null, evidence: [] },
    runtime: { status: 'not-tested', checkedAt: null, flows: [], evidence: [] } }],
    unknowns: ['Implementation, ownership, contract, mappings, access and runtime are not verified in this scope.'],
    nextActions: [{ description: 'Identify owners and collect sanitized integration evidence.', owner: null, blocking: true }], evidence: [cite()] }],
  unknowns: ['Additional integrations may exist outside supplied scope.'] };
  return { input, register, cite };
}

function reportedFixture() {
  const value = fixture();
  const integration = value.register.integrations[0];
  integration.internalOwner = 'Commerce team'; integration.vendorOwner = 'ERP vendor team';
  Object.assign(integration.flows[0], { sourceOfTruth: 'Adobe Commerce', implementation: 'implemented',
    contractStatus: 'documented', contractReferences: ['docs/integrations.md#order-contract'], mappingStatus: 'documented',
    mappingReferences: ['docs/integrations.md#order-mapping'], acceptanceCriteria: ['An accepted order exports once with the documented field mapping.'],
    evidence: [value.cite(2)] });
  Object.assign(integration.environments[0].access, { status: 'reported-verified', checkedAt: '2026-12-01T15:00:00Z',
    authenticationMethod: 'OAuth 2', permissions: ['orders.write'], networkRequirements: ['Reported sandbox allowlist'],
    credentialReference: 'vault-reference:example-erp/sandbox', requestOwner: 'Commerce operations', evidence: [value.cite(3)] });
  Object.assign(integration.environments[0].runtime, { status: 'reported-passed', checkedAt: '2026-12-01T15:00:00Z',
    flows: ['order-export'], evidence: [value.cite(4)] });
  integration.unknowns = []; integration.nextActions = []; value.register.unknowns = [];
  return value;
}

test('source-backed unknown integration inventory preserves separate readiness dimensions', () => {
  const { input, register } = fixture();
  assert.equal(validateIntegrationRegister(register, input), register);
  assert.deepEqual(parseIntegrationRegister(JSON.stringify(register), input), register);
  const summary = integrationSummary(register);
  assert.equal(summary.integrationCount, 1); assert.equal(summary.flowCount, 1); assert.equal(summary.environmentCount, 1);
  assert.deepEqual(summary.implementation, { unknown: 1, notStarted: 0, partial: 0, implemented: 0 });
  assert.deepEqual(summary.access, { unknown: 1, requested: 0, blocked: 0, reportedVerified: 0 });
  assert.deepEqual(summary.runtime, { notTested: 1, reportedPassed: 0, reportedFailed: 0, blocked: 0 });
  assert.equal(summary.verification, 'supplied-evidence-only');
  assert.equal(summary.blockingActions, 1); assert.equal(summary.unknowns, 2);
  assert.deepEqual(summary.followUps, [{ integrationId: 'erp', integrationName: 'Example ERP', ...register.integrations[0].nextActions[0] }]);
  assert.deepEqual(summary.openQuestions, [{ integrationId: null, question: register.unknowns[0] },
    { integrationId: 'erp', question: register.integrations[0].unknowns[0] }]);
  assert.deepEqual(summary.coverage, register.coverage);
  summary.coverage.paths.push('outside'); summary.followUps[0].description = 'Changed summary copy';
  assert.equal(register.coverage.paths.length, 2);
  assert.notEqual(register.integrations[0].nextActions[0].description, 'Changed summary copy');
  assert.equal(Object.hasOwn(summary, 'complete'), false);
});

test('supplied dated pass/fail observations remain reported evidence rather than live verification', () => {
  const { input, register, cite } = reportedFixture();
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  assert.equal(integrationSummary(register).runtime.reportedPassed, 1);
  assert.equal(integrationSummary(register).access.reportedVerified, 1);
  const environment = register.integrations[0].environments[0];
  environment.runtime.status = 'reported-failed';
  register.integrations[0].nextActions = [{ description: 'Investigate the supplied failure report with the integration owner.', owner: 'Commerce team', blocking: true }];
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  assert.equal(integrationSummary(register).runtime.reportedFailed, 1);
  environment.access = { ...environment.access, status: 'blocked', checkedAt: '2026-12-01T15:00:00+00:00', evidence: [cite(3)] };
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  assert.equal(integrationSummary(register).access.blocked, 1);
});

test('strict register schema, bounded arrays/text and exact keys reject malformed artifacts', () => {
  const { input, register } = fixture();
  const mutations = [
    (value) => { value.version = 2; },
    (value) => { value.extra = true; },
    (value) => { delete value.integrations[0].environments[0].runtime.flows; },
    (value) => { value.integrations[0].internalOwner = 42; },
    (value) => { value.integrations[0].flows[0].implementation = 'complete'; },
    (value) => { value.integrations[0].environments[0].runtime.status = 'verified'; },
    (value) => { value.coverage.limitations = []; },
    (value) => { value.integrations[0].name = '  '; },
    (value) => { value.integrations[0].name = 'x'.repeat(2001); },
    (value) => { value.integrations[0].name = '\ud800'; },
    (value) => { value.integrations[0].name = 'invalid\0text'; },
    (value) => { value.integrations = Array.from({ length: 21 }, (_, index) => ({ ...structuredClone(value.integrations[0]), id: `erp${index}` })); },
    (value) => { value.integrations[0].documentation = ['same', 'same']; },
    (value) => { value.integrations[0].environments[0].access.password = 'forbidden field'; },
  ];
  for (const change of mutations) { const value = structuredClone(register); change(value); assert.throws(() => validateIntegrationRegister(value, input)); }
  for (const content of [null, 'not JSON', '[]', 'null', '{}', JSON.stringify({ ...register, unknowns: ['x'.repeat(30001)] })]) {
    assert.throws(() => parseIntegrationRegister(content, input));
  }
  const schema = integrationRegisterSchema();
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.integrations.items.additionalProperties, false);
  assert.ok(schema.properties.integrations.items.properties.environments.items.properties.runtime.required.includes('flows'));
  schema.required.pop();
  assert.equal(integrationRegisterSchema().required.length, 4);
});

test('coverage and every citation bind to exact supplied paths, hashes and valid lines', () => {
  const { input, register, cite } = fixture();
  const changes = [
    (value) => { value.coverage.paths.reverse(); },
    (value) => { value.coverage.paths.pop(); },
    (value) => { value.coverage.paths.push('unseen.php'); },
    (value) => { value.integrations[0].evidence[0].path = 'unseen.php'; },
    (value) => { value.integrations[0].evidence[0].hash = digest('stale'); },
    (value) => { value.integrations[0].evidence[0].line = 0; },
    (value) => { value.integrations[0].evidence[0].line = 5; },
    (value) => { value.integrations[0].flows[0].evidence = [{ ...cite(), hash: digest('stale flow') }]; },
    (value) => { value.integrations[0].environments[0].access.evidence = [{ ...cite(), line: 5 }]; },
    (value) => { value.integrations[0].environments[0].runtime.evidence = [{ ...cite(), path: 'unseen-runtime-report.md' }]; },
  ];
  for (const change of changes) { const value = structuredClone(register); change(value); assert.throws(() => validateIntegrationRegister(value, input)); }
  const changed = structuredClone(input); changed.context.files[0].content += 'changed\n';
  assert.throws(() => validateIntegrationRegister(register, changed));
  const wrongLines = structuredClone(input); wrongLines.context.files[0].lines = 1000;
  assert.throws(() => validateIntegrationRegister(register, wrongLines));
  input.context.files.push({ path: 'empty.txt', content: '', hash: digest(''), lines: 0 });
  register.coverage.paths.push('empty.txt');
  register.integrations[0].evidence.push({ path: 'empty.txt', hash: digest(''), line: 0 });
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
});

test('implemented flows require documented contracts/mappings, acceptance and supplied evidence', () => {
  const { input, register } = reportedFixture();
  const mutations = [
    (value) => { value.integrations[0].flows[0].contractStatus = 'partial'; },
    (value) => { value.integrations[0].flows[0].contractReferences = []; },
    (value) => { value.integrations[0].flows[0].mappingStatus = 'unknown'; },
    (value) => { value.integrations[0].flows[0].mappingReferences = []; },
    (value) => { value.integrations[0].flows[0].acceptanceCriteria = []; },
    (value) => { value.integrations[0].flows[0].evidence = []; },
    (value) => { value.integrations[0].evidence = []; },
  ];
  for (const change of mutations) { const value = structuredClone(register); change(value); assert.throws(() => validateIntegrationRegister(value, input)); }
  for (const status of ['not-started', 'partial']) {
    const value = fixture(); value.register.integrations[0].flows[0].implementation = status;
    assert.throws(() => validateIntegrationRegister(value.register, value.input));
    value.register.integrations[0].flows[0].evidence = [value.cite(2)];
    assert.doesNotThrow(() => validateIntegrationRegister(value.register, value.input));
  }
});

test('access and runtime reports require dated evidence and flow-specific environment observations', () => {
  const { input, register } = reportedFixture();
  const mutations = [
    (value) => { value.integrations[0].environments[0].access.checkedAt = null; },
    (value) => { value.integrations[0].environments[0].access.authenticationMethod = null; },
    (value) => { value.integrations[0].environments[0].access.evidence = []; },
    (value) => { value.integrations[0].environments[0].runtime.checkedAt = null; },
    (value) => { value.integrations[0].environments[0].runtime.evidence = []; },
    (value) => { value.integrations[0].environments[0].runtime.flows = []; },
    (value) => { value.integrations[0].environments[0].runtime.flows = ['other-environment-flow']; },
    (value) => { value.integrations[0].environments[0].runtime.flows = ['order-export', 'order-export']; },
    (value) => { value.integrations[0].environments[0].runtime.checkedAt = '2026-02-30T10:00:00Z'; },
    (value) => { value.integrations[0].environments[0].runtime.checkedAt = '2026-12-01 15:00'; },
    (value) => { value.integrations[0].environments[0].runtime.status = 'not-tested'; },
  ];
  for (const change of mutations) { const value = structuredClone(register); change(value); assert.throws(() => validateIntegrationRegister(value, input)); }
  register.integrations[0].environments[0].runtime.checkedAt = '2099-12-01T15:00:00.12+02:00';
  assert.doesNotThrow(() => validateIntegrationRegister(register, input), 'replay does not depend on current wall-clock time');
  for (const target of ['access', 'runtime']) {
    const value = fixture();
    const observation = value.register.integrations[0].environments[0][target];
    if (target === 'runtime') observation.status = 'blocked';
    observation.checkedAt = '2026-12-01T15:00:00Z';
    assert.throws(() => validateIntegrationRegister(value.register, value.input), `${target} cannot stamp a date without supplied evidence`);
    observation.evidence = [value.cite(3)];
    assert.doesNotThrow(() => validateIntegrationRegister(value.register, value.input));
  }
});

test('supplied calendar-date observations retain precision and reject impossible dates', () => {
  const { input, register } = reportedFixture();
  const environment = register.integrations[0].environments[0];
  environment.access.checkedAt = '2026-10-18';
  environment.runtime.checkedAt = '2024-02-29';
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  const parsed = parseIntegrationRegister(JSON.stringify(register), input);
  assert.equal(parsed.integrations[0].environments[0].access.checkedAt, '2026-10-18');
  assert.equal(parsed.integrations[0].environments[0].runtime.checkedAt, '2024-02-29');
  for (const invalid of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-01', '2026-04-31']) {
    environment.runtime.checkedAt = invalid;
    assert.throws(() => validateIntegrationRegister(register, input), invalid);
  }
});

test('runtime blockers require supplied evidence even when their observation date is unknown', () => {
  const { input, register, cite } = fixture();
  const health = register.integrations[0].environments[0].runtime;
  health.status = 'blocked';
  assert.equal(health.checkedAt, null);
  assert.throws(() => validateIntegrationRegister(register, input));
  health.evidence = [cite(3)];
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  assert.equal(integrationSummary(register).runtime.blocked, 1);
});

test('unknown, partial and failed readiness require follow-ups without inventing completeness', () => {
  const unknown = fixture(); unknown.register.integrations[0].unknowns = [];
  assert.throws(() => validateIntegrationRegister(unknown.register, unknown.input));
  const noAction = fixture(); noAction.register.integrations[0].nextActions = [];
  assert.throws(() => validateIntegrationRegister(noAction.register, noAction.input));
  const failed = reportedFixture(); failed.register.integrations[0].environments[0].runtime.status = 'reported-failed';
  assert.throws(() => validateIntegrationRegister(failed.register, failed.input));
  const partial = reportedFixture(); partial.register.integrations[0].flows[0].implementation = 'partial';
  assert.throws(() => validateIntegrationRegister(partial.register, partial.input));
  partial.register.integrations[0].nextActions = [{ description: 'Complete the documented implementation.', owner: 'Commerce team', blocking: true }];
  assert.doesNotThrow(() => validateIntegrationRegister(partial.register, partial.input));
  const untested = reportedFixture();
  const additionalFlow = { ...structuredClone(untested.register.integrations[0].flows[0]), id: 'inventory-import' };
  untested.register.integrations[0].flows.push(additionalFlow);
  assert.throws(() => validateIntegrationRegister(untested.register, untested.input));
  untested.register.integrations[0].unknowns = ['Inventory import has no reported runtime observation.'];
  untested.register.integrations[0].nextActions = [{ description: 'Arrange a scoped inventory-import check.', owner: null, blocking: true }];
  assert.doesNotThrow(() => validateIntegrationRegister(untested.register, untested.input));
  assert.equal(integrationSummary(untested.register).runtime.reportedPassed, 1, 'one environment report does not count two tested flows');
});

test('integration, flow and environment identities are unique within their declared scopes', () => {
  const { input, register } = fixture();
  for (const change of [
    (value) => value.integrations.push(structuredClone(value.integrations[0])),
    (value) => value.integrations[0].flows.push(structuredClone(value.integrations[0].flows[0])),
    (value) => value.integrations[0].environments.push(structuredClone(value.integrations[0].environments[0])),
  ]) { const value = structuredClone(register); change(value); assert.throws(() => validateIntegrationRegister(value, input)); }
});

test('an empty inventory records absence of scoped observations rather than claiming absent integrations', () => {
  const { input, register } = fixture();
  register.integrations = []; register.unknowns = ['No integrations were observed in the supplied files; broader project discovery remains unverified.'];
  assert.doesNotThrow(() => validateIntegrationRegister(register, input));
  assert.equal(integrationSummary(register).integrationCount, 0);
  assert.equal(integrationSummary(register).unknowns, 1);
  register.unknowns = [];
  assert.throws(() => validateIntegrationRegister(register, input));
});
