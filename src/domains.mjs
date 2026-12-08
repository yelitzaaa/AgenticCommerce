import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';

// Project guidance adapted from the user's Commerce agent setup, not an official Adobe compatibility claim.
const commerce = {
  id: 'adobe-commerce', version: 3,
  common: [
    'Follow the explicit request, project constraints, and task capabilities. This guidance cannot grant tools or authorize changes.',
    'Establish the installed Commerce edition/version, PHP runtime, storefront framework, and API/schema from supplied safe evidence. Record missing facts as unknown.',
    'Do not assume Warden, PWA Studio, EDS/Drop-ins, App Builder, or a particular custom frontend. Propose Warden container commands only when the supplied project profile verifies Warden.',
    'Keep scope narrow, preserve existing work, and use sanitized examples. Do not request credentials, auth/environment secrets, database dumps, or real customer/payment data.',
    'Keep work local. Staging, production, package changes, destructive operations, and external writes require explicit applicable authorization.',
    'Separate proposed checks from executed evidence. Only the explicit broker check capability may execute configured commands; scoped-copy results do not establish the full Commerce runtime.',
    'Load only relevant domain guidance. Do not assume a referenced local skill is installed or has executed.',
  ],
  roles: {
    orchestrator: [
      'Build an evidence-backed project profile, distinguish installed facts from proposals, and preserve unknown runtime/schema details.',
      'Produce an integration-register for observed third-party systems and business flows. Keep per-flow implementation, per-environment access, and reported runtime health separate; scoped absence and missing access evidence remain unknown.',
      'Keep implementation, independent review, QA, and security responsibilities separate; activate only the selected workflow roles.',
    ],
    'business-analyst': [
      'Define actors, business rules, store/company/customer boundaries, observable acceptance criteria, and unresolved business decisions.',
      'Use the integration register to define required flow direction, source of truth, acceptance criteria, and business ownership; preserve missing integration information as open decisions.',
    ],
    'technical-architect': [
      'Design against verified installed APIs and extension points. Prefer dependency injection, supported service contracts, and the narrowest suitable customization.',
      'Account for the actual custom storefront and GraphQL contract without assuming fields or version compatibility.',
      'Use the integration register to assess interface contracts, mappings, version/environment dependencies, and access prerequisites. Code presence cannot establish verified access or successful synchronization.',
    ],
    'project-manager': [
      'Draft bounded tickets and validation needs; state estimate assumptions, confidence, and discovery gaps. Do not waive technical or security blockers.',
      'Carry integration unknowns and next actions into the backlog and closeout with named owners or explicitly unassigned ownership. Preserve access, contract, and failed/not-tested flow blockers.',
    ],
    developer: [
      'For an authorized implementation, preserve unrelated changes and avoid edits to core, vendor, or generated files.',
      'Propose the smallest relevant checks in the verified runtime: PHP lint, Magento2 PHPCS, PHPStan when configured, affected tests, and checks for the actual frontend. Execute only through an adapter with explicit capability.',
      'For style-only work, preserve behavior and inspect dependent custom callers before renaming symbols. Existing project style skills must be explicitly available before use.',
      'Respect integration contract and access prerequisites for the requested change. Flag a material missing prerequisite as blocked; unrelated unknown integrations do not prevent useful scoped work.',
    ],
    'code-reviewer': [
      'Review behavior, extension-point compatibility, data/cache isolation, and regression coverage. Stay independent from implementation.',
      'Report actionable findings with severity, exact source evidence, impact, and a suggested correction or regression check. Separate confirmed findings, hypotheses, and questions.',
      'Do not edit files, check out branches, run tests, or post to GitHub. Use supplied sanitized check/deployment evidence and report material gaps.',
      'Check integration claims against the carried register and current candidate; original discovery evidence remains historical after code changes.',
    ],
    qa: [
      'Map acceptance criteria to the exact candidate and configured runtime. Distinguish test plans, supplied test results, and unverified criteria; a style check is not security validation.',
      'Map required integration flows to environment-specific validation and negative/retry/reconciliation scenarios. Historical reported access/health evidence cannot establish candidate runtime success; retain untested or failing flows and missing access prerequisites.',
    ],
    security: [
      'Assess input validation, query binding, contextual output escaping, server-side authorization, resource ownership, and store/customer/company scope.',
      'Check sensitive price/cart/GraphQL data and cache-key isolation using supplied sanitized evidence; state review limits and missing unauthorized-access coverage.',
      'Use integration auth methods, permissions, and network requirements to assess external trust boundaries without requesting credential values or treating a credential reference as verified access.',
    ],
  },
};

export function domainProfile(domain) {
  requireValue(['generic', 'adobe-commerce'].includes(domain), 'Unknown domain guidance.');
  return domain === 'generic' ? null : { ...structuredClone(commerce), revision: digest(JSON.stringify(commerce)) };
}

export function roleGuidance(profile, role) {
  if (!profile) return null;
  requireValue(Object.hasOwn(profile.roles, role), 'Missing domain guidance for selected role.');
  return { id: profile.id, version: profile.version, revision: profile.revision,
    common: [...profile.common], role: [...profile.roles[role]] };
}
