---
name: commerce-development
description: Implement a bounded Adobe Commerce or Magento change using the verified project runtime, extension points, and storefront contracts.
---

# Commerce development

Start from the task's requirements, technical design, project profile, original source, and current candidate. Preserve existing work and propose only replacements within the implementation task's explicit paths. Missing scope or an unverified API contract is a gap to report rather than permission to invent a compatible implementation.

For PHP customizations, prefer dependency injection, supported service contracts, and the narrowest suitable extension point. Check installed interfaces and parent signatures before changing a plugin, preference, observer, resolver, or override. Keep core, vendor, and generated files unchanged. Do not introduce a package, migration, schema, or deployment change through an ordinary source proposal.

For frontend/API changes, follow the actual framework and installed GraphQL/schema contracts. Trace store/customer/company context and cache behavior when the change uses scoped data. Use sanitized fixtures; preserve server-side ownership checks and context-appropriate escaping.

Propose the smallest relevant checks in the verified runtime: affected tests, PHP lint, [Magento2 coding-standard inspection](https://developer.adobe.com/commerce/php/coding-standards/), configured PHPStan, and actual frontend checks as applicable. A proposed command is not executed evidence. Invoke a check only through a tool and authorization explicitly present in the task; report passed, failed, blocked, and not-run separately.
