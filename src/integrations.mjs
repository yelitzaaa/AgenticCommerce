import { digest } from './snapshot.mjs';

const MAX_BYTES = 30000;
const implementation = ['unknown', 'not-started', 'partial', 'implemented'];
const contract = ['unknown', 'partial', 'documented'];
const access = ['unknown', 'requested', 'blocked', 'reported-verified'];
const runtime = ['not-tested', 'reported-passed', 'reported-failed', 'blocked'];
const timestampPattern = '^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2}))?$';
const text = { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' };
const nullableText = { ...text, type: ['string', 'null'] };
const identifier = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$' };
const timestamp = { type: ['string', 'null'], maxLength: 40, pattern: timestampPattern };
const array = (items, maxItems = 20, minItems = 0, uniqueItems = false) => ({ type: 'array', items, minItems, maxItems, ...(uniqueItems ? { uniqueItems: true } : {}) });
const strings = (maxItems = 20, minItems = 0) => array(text, maxItems, minItems, true);
const object = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const citation = object({ path: text, line: { type: 'integer', minimum: 0 }, hash: { type: 'string', pattern: '^[a-f0-9]{64}$' } });
const evidence = array(citation);
const flow = object({ id: identifier, name: text, source: text, target: text, sourceOfTruth: nullableText,
  implementation: { type: 'string', enum: implementation }, contractStatus: { type: 'string', enum: contract }, contractReferences: strings(),
  mappingStatus: { type: 'string', enum: contract }, mappingReferences: strings(), acceptanceCriteria: strings(), evidence });
const environment = object({ name: { ...text, maxLength: 80 },
  access: object({ status: { type: 'string', enum: access }, checkedAt: timestamp, authenticationMethod: nullableText,
    permissions: strings(), networkRequirements: strings(), credentialReference: nullableText, requestOwner: nullableText, evidence }),
  runtime: object({ status: { type: 'string', enum: runtime }, checkedAt: timestamp,
    flows: array(identifier, 20, 0, true), evidence }) });
const schema = object({ version: { type: 'integer', const: 1 },
  coverage: object({ paths: array(text, 256, 0, true), limitations: strings(20, 1) }),
  integrations: array(object({ id: identifier, name: text, category: text, internalOwner: nullableText, vendorOwner: nullableText,
    documentation: strings(), flows: array(flow), environments: array(environment, 8), unknowns: strings(),
    nextActions: array(object({ description: text, owner: nullableText, blocking: { type: 'boolean' } })), evidence })),
  unknowns: strings() });
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

export function integrationRegisterSchema() { return structuredClone(schema); }

function validateShape(value, definition, location) {
  const matches = (type) => type === 'null' ? value === null
    : type === 'array' ? Array.isArray(value)
      : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
        : type === 'integer' ? Number.isSafeInteger(value) : typeof value === type;
  requireValue((Array.isArray(definition.type) ? definition.type : [definition.type]).some(matches), `${location} has an invalid type.`);
  if (Object.hasOwn(definition, 'const')) requireValue(value === definition.const, `${location} has an unsupported value.`);
  if (definition.enum) requireValue(definition.enum.includes(value), `${location} has an unsupported status.`);
  if (value === null) return;
  if (typeof value === 'string') {
    const length = [...value].length;
    requireValue(!value.includes('\0') && Buffer.from(value, 'utf8').toString('utf8') === value
      && (definition.minLength === undefined || length >= definition.minLength)
      && (definition.maxLength === undefined || length <= definition.maxLength)
      && (definition.pattern === undefined || new RegExp(definition.pattern).test(value)), `${location} requires bounded nonempty text in the declared format.`);
  } else if (Array.isArray(value)) {
    requireValue(value.length >= definition.minItems && value.length <= definition.maxItems
      && (!definition.uniqueItems || new Set(value.map((item) => JSON.stringify(item))).size === value.length), `${location} has invalid length or duplicate entries.`);
    value.forEach((item, index) => validateShape(item, definition.items, `${location}[${index}]`));
  } else if (typeof value === 'object') {
    requireValue(Object.keys(value).length === definition.required.length
      && definition.required.every((key) => Object.hasOwn(value, key)), `${location} has missing or unexpected fields.`);
    for (const [key, nested] of Object.entries(definition.properties)) validateShape(value[key], nested, `${location}.${key}`);
  } else if (typeof value === 'number' && definition.minimum !== undefined) {
    requireValue(value >= definition.minimum, `${location} is outside the allowed range.`);
  }
}

function validTimestamp(value) {
  if (value === null) return true;
  // Preserve the supplied observation's ISO calendar-date or timestamp precision.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const local = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  return new Date(local).toISOString() === local;
}

function validateCitations(citations, files) {
  for (const citation of citations) {
    const file = files.get(citation.path);
    requireValue(file && file.hash === citation.hash && Number.isSafeInteger(file.lines)
      && (file.lines === 0 ? citation.line === 0 : citation.line >= 1 && citation.line <= file.lines),
    'Integration evidence is outside the exact supplied source context.');
  }
}

export function validateIntegrationRegister(value, input) {
  // These are supplied-document claims, not live access/runtime proof or a secret scanner.
  validateShape(value, schema, 'Integration register');
  requireValue(Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES, 'Integration register exceeds 30000 UTF-8 bytes; narrow the supplied integration scope.');
  requireValue(Array.isArray(input?.context?.files), 'Integration discovery requires an explicit supplied source context.');
  const files = new Map();
  for (const file of input.context.files) {
    requireValue(typeof file?.path === 'string' && !files.has(file.path) && typeof file.content === 'string'
      && digest(file.content) === file.hash && Number.isSafeInteger(file.lines)
      && file.lines === (file.content ? file.content.replace(/\n$/, '').split('\n').length : 0),
    'Integration discovery source context has duplicate paths or changed hashes.');
    files.set(file.path, file);
  }
  requireValue(JSON.stringify(value.coverage.paths) === JSON.stringify(input.context.files.map((file) => file.path)),
    'Integration coverage must list every supplied context path in its original order.');
  requireValue(value.integrations.length > 0 || value.unknowns.length > 0,
    'An empty inventory must record that integrations were not observed in the supplied scope.');
  const ids = new Set();
  for (const integration of value.integrations) {
    requireValue(!ids.has(integration.id), 'Integration ids must be unique.');
    ids.add(integration.id);
    requireValue(integration.evidence.length > 0, 'An observed integration requires supplied source evidence.');
    validateCitations(integration.evidence, files);
    let unknown = integration.internalOwner === null || integration.vendorOwner === null
      || integration.documentation.length === 0 || integration.flows.length === 0 || integration.environments.length === 0;
    let incomplete = unknown;
    const flows = new Set();
    for (const current of integration.flows) {
      requireValue(!flows.has(current.id), 'Business flow ids must be unique within an integration.');
      flows.add(current.id);
      validateCitations(current.evidence, files);
      requireValue(current.implementation === 'unknown' && current.contractStatus === 'unknown' && current.mappingStatus === 'unknown'
        || current.evidence.length > 0, 'Nonunknown flow implementation, contract, and mapping claims require supplied evidence.');
      requireValue(current.contractStatus !== 'documented' || current.contractReferences.length > 0,
        'A documented flow contract requires references.');
      requireValue(current.mappingStatus !== 'documented' || current.mappingReferences.length > 0,
        'Documented flow mappings require references.');
      requireValue(current.implementation !== 'implemented' || (current.acceptanceCriteria.length > 0
        && current.contractStatus === 'documented' && current.mappingStatus === 'documented'),
      'An implemented flow requires acceptance criteria and documented contract/mapping references.');
      unknown ||= current.sourceOfTruth === null || current.implementation === 'unknown' || current.contractStatus === 'unknown'
        || current.mappingStatus === 'unknown' || current.acceptanceCriteria.length === 0;
      incomplete ||= current.implementation !== 'implemented' || current.contractStatus !== 'documented' || current.mappingStatus !== 'documented';
    }
    const environments = new Set();
    for (const current of integration.environments) {
      requireValue(!environments.has(current.name), 'Environment names must be unique within an integration.');
      environments.add(current.name);
      const { access: availability, runtime: health } = current;
      validateCitations(availability.evidence, files);
      validateCitations(health.evidence, files);
      requireValue(validTimestamp(availability.checkedAt) && validTimestamp(health.checkedAt), 'Integration check dates must be valid ISO calendar dates or timestamps from supplied evidence.');
      requireValue((availability.checkedAt === null || availability.evidence.length > 0)
        && (health.checkedAt === null || health.evidence.length > 0), 'Every reported access/runtime check date requires supplied evidence.');
      requireValue(availability.status === 'unknown' || availability.evidence.length > 0,
        'Requested, blocked, and reported-verified access require supplied evidence.');
      requireValue(availability.status !== 'reported-verified' || (availability.checkedAt !== null && availability.authenticationMethod !== null),
        'Reported-verified access requires a dated observation and authentication method.');
      requireValue(health.flows.every((id) => flows.has(id)), 'Runtime evidence references a flow outside its integration.');
      requireValue(!['reported-passed', 'reported-failed'].includes(health.status)
        || (health.checkedAt !== null && health.evidence.length > 0 && health.flows.length > 0),
      'Reported runtime outcomes require dated evidence and explicit tested business flows.');
      requireValue(health.status !== 'blocked' || health.evidence.length > 0,
        'A reported runtime blocker requires supplied evidence; missing observations remain not-tested.');
      requireValue(health.status !== 'not-tested' || (health.checkedAt === null && health.flows.length === 0),
        'An untested environment must not claim a check date or tested business flows.');
      unknown ||= availability.status === 'unknown' || availability.authenticationMethod === null || availability.credentialReference === null
        || availability.requestOwner === null || availability.permissions.length === 0 || availability.networkRequirements.length === 0
        || health.status === 'not-tested' || health.flows.length !== flows.size;
      incomplete ||= availability.status !== 'reported-verified' || health.status !== 'reported-passed'
        || health.flows.length !== flows.size;
    }
    unknown ||= integration.nextActions.some((action) => action.owner === null);
    requireValue(!unknown || integration.unknowns.length > 0, 'Missing or unknown integration facts must be recorded in unknowns.');
    requireValue(!(unknown || incomplete || integration.unknowns.length > 0) || integration.nextActions.length > 0,
      'Unknown, incomplete, or failed integration readiness requires next actions.');
  }
  return value;
}

export function parseIntegrationRegister(content, input) {
  requireValue(typeof content === 'string' && Buffer.byteLength(content) <= MAX_BYTES, 'Integration register content must be a JSON string within 30000 UTF-8 bytes.');
  let value;
  try { value = JSON.parse(content); } catch { throw new Error('Integration register content must contain a JSON object.'); }
  return validateIntegrationRegister(value, input);
}

export function integrationSummary(register) {
  validateShape(register, schema, 'Integration register');
  const summary = { integrationCount: register.integrations.length, flowCount: 0, environmentCount: 0,
    coverage: structuredClone(register.coverage), followUps: [],
    openQuestions: register.unknowns.map((question) => ({ integrationId: null, question })),
    implementation: { unknown: 0, notStarted: 0, partial: 0, implemented: 0 },
    access: { unknown: 0, requested: 0, blocked: 0, reportedVerified: 0 },
    runtime: { notTested: 0, reportedPassed: 0, reportedFailed: 0, blocked: 0 },
    blockingActions: 0, unknowns: register.unknowns.length, verification: 'supplied-evidence-only' };
  const key = (value) => value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  for (const integration of register.integrations) {
    summary.flowCount += integration.flows.length;
    summary.environmentCount += integration.environments.length;
    summary.blockingActions += integration.nextActions.filter((action) => action.blocking).length;
    summary.unknowns += integration.unknowns.length;
    summary.followUps.push(...integration.nextActions.map((action) => ({ integrationId: integration.id,
      integrationName: integration.name, ...structuredClone(action) })));
    summary.openQuestions.push(...integration.unknowns.map((question) => ({ integrationId: integration.id, question })));
    for (const flow of integration.flows) summary.implementation[key(flow.implementation)]++;
    for (const environment of integration.environments) {
      summary.access[key(environment.access.status)]++;
      summary.runtime[key(environment.runtime.status)]++;
    }
  }
  return summary;
}
