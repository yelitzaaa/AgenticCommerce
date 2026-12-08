---
name: commerce-integration-discovery
description: Build and carry a scoped Adobe Commerce integration register with separate flow implementation, environment access, runtime evidence, owners, and delivery gaps.
---

# Commerce integration discovery

Use only supplied scoped documents/source and the available source tools. Inventory relevant systems and directional flows: ERP, PIM, WMS, OMS, CRM, payment, shipping, tax, search, analytics, and other integrations when evidence identifies them. Record source/target, business purpose, owner, trigger/schedule, contract/version, mapping, and failure/reconciliation behavior as known or unknown. Do not invent integrations to fill the list.

Keep three questions separate for each flow: what implementation is evidenced, what access is known for each environment, and what runtime behavior was observed or reported. Missing code means only not observed in the inspected scope; a request for access is not provisioned access, and existing configuration is not proof that access or runtime execution works. Never infer access from credentials, search for secrets, or connect to an endpoint. Credential references are logical names only, never values.

Attach exact supplied evidence and its date/environment/revision when available. Label historic or supplied test reports as reported evidence, with provenance and unknowns; they are not a current executed check. Distinguish source observations, maintainer statements, hypotheses, and gaps. Leave absent owners/contracts/mappings explicit rather than asserting completeness.

Carry the register into requirements, design, backlog, implementation, and QA. Preserve business rules and observable acceptance criteria for relevant flows. Assign each material gap a concrete next action, named owner, and blocking status; owners not supplied remain unassigned. Separate access-provisioning work from code work and verification work. Developers must honor the register's bounded contracts and unresolved dependencies; QA must state missing environment/access evidence. This skill grants no live checks, tools, scope expansion, or additional worker dispatches.
