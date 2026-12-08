---
name: magento-module-style
description: Inspect and propose behavior-preserving PHP style fixes within an explicitly selected Adobe Commerce or Magento module.
---

# Magento module style

Resolve the user's named module and explicit files against the Commerce root. Inspect applicable project guidance and existing changes before proposing edits; do not select a module from unrelated prior work.

Use the project's configured PHP runtime and installed PHP_CodeSniffer standards. When evidence verifies Warden, propose commands in its PHP container rather than assuming host PHP matches. Check installed PHPCS version, registered standards, and module rules before choosing a command. [Adobe documents Magento2 inspection](https://developer.adobe.com/commerce/php/coding-standards/); use PSR12 as an additional pass only when the project or request specifies it. Do not install tooling or update Composer to make a style task runnable.

If permitted tools execute PHPCS, preserve the baseline report. Fixability comes from its fixable marker/field, not error severity. PHPCBF mutates files and requires an explicitly authorized mutation tool; merely reading this skill supplies no execution permission. Otherwise propose changes through the implementation replacement contract.

Keep behavior and public contracts intact. Before renaming a symbol, trace relevant custom callers and overrides within available scope. Request missing scope if a safe correction needs other files. Report unresolved diagnostics and exact suggested checks; style success does not establish behavior or security validation.
