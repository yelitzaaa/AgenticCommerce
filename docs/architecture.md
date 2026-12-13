# Architecture and roadmap

AgenticCommerce separates **planning**, **bounded worker execution**, and **explicit local application**. The orchestrator owns the run; specialist roles return revision-bound artifacts, and a shared broker controls permitted tool calls.

For commands and onboarding, start with the [README](../README.md). This document explains the components, handoffs, and evidence required at each boundary.

## Source and scope

This project starts from the supplied **Commerce Agent Workflow Blueprint, draft v0.1**. Its first intended target is an existing Adobe Commerce PaaS checkout with a custom frontend. No Commerce checkout has been inspected or validated by this project yet.

The blueprint's linked companion JSON and earlier starter were not imported. The request format here is an initial implementation contract, not a claim of compatibility with that absent contract. Private document-library URLs are deliberately excluded from public project files. Assertions about prior design validation belong to the supplied blueprint, not to this implementation's runtime verification.

## System at a glance

```mermaid
flowchart TD
    I["CLI request and source scope"] --> P["Planner: validate stages and budgets"]
    P --> N["Plan with pending artifacts"]
    P -. "Explicit run" .-> E["Executor / orchestrator<br/>Canonical run state"]
    E -- "Revision-bound task inputs" --> A["Selected Codex, Copilot or Claude adapter"]
    A -- "JSON results or broker requests" --> E
    E -- "Validated portable calls" --> B["Scoped tool broker"]
    B -- "Recorded tool results" --> E
    E --> S["Saved artifacts, candidate and evidence"]
    S -. "Separate explicit apply command" .-> G["Saved-chain and checkout guards"]
    G -- "Passing guards" --> W["Write candidate to original checkout"]
```

**The arrows show ownership and handoffs.** Roles and model turns execute sequentially. Native model tools remain disabled; the orchestrator validates each portable broker request. Planning leaves artifacts pending, execution saves results, and application validates the saved evidence without rerunning workers or checks.

## The agent team

| Role | Responsibility | Primary handoff |
| --- | --- | --- |
| Orchestrator | Enforce scope, schedule stages, validate results, and maintain canonical state | Project profile, task inputs, and run records |
| Business Analyst | Define observable behavior, assumptions, and open decisions | Requirements and acceptance criteria |
| Technical Architect | Inspect supplied evidence and define the technical approach | Technical design or architecture findings |
| Project Manager | Organize work, estimation assumptions, and closeout | Work plan, estimate or estimate gap, and delivery summary |
| Developer | Investigate a defect or propose authorized existing-file replacements | Investigation or candidate implementation |
| Code Reviewer | Independently assess the scoped candidate | Evidence-backed findings and finding dispositions |
| QA | Describe reproduction and assess candidate coverage using available evidence | Reproduction, validation, and configured acceptance coverage |
| Security | Assess unknown risk or review activated trust boundaries | Security findings or explicit review limits |

**Each specialist has a role contract.** The selected workflow determines which roles participate. The PM owns planning and summary artifacts; the orchestrator retains scheduling, validation, and state ownership. Independent reviewer and QA results refer to the exact candidate revision.

## Implemented foundation

### Workflow contracts and tools

- `src/workflows.mjs`: eight roles and explicit workflow stage definitions.
- `src/contracts.mjs`: request validation, dependency validation, scheduling, and a structural evidence-revision guard.
- `src/planner.mjs`: bounded task envelopes, pending artifact references, permissions, and dispatch-budget declarations.
- `src/domains.mjs`: optional, versioned Adobe Commerce guidance derived from the user's local agent setup.
- `src/skills.mjs` and `skills/`: deterministic built-in skill metadata, role/stage selection, and standard `SKILL.md` procedures.
- `src/integrations.mjs`: typed integration-register validation with distinct implementation, access, runtime, and evidence records.
- `src/tools.mjs`: role-authorized frozen-context tools, patch validation, and explicitly configured candidate checks.
- `src/tool-session.mjs`: broker record integrity, check-evidence validation, and synchronous saved-turn replay.

### Source state and candidate application

- `src/snapshot.mjs`: Git base/index and workspace fingerprints.
- `src/store.mjs`: initial run persistence and snapshot reconciliation.
- `src/context.mjs` and `src/worker-contract.mjs`: scoped source bundles, resolved artifact inputs, and independently validated worker results/citations.
- `src/candidate.mjs`: validated existing-file replacement proposals, deterministic candidate identities, and reviewable Git patches.
- `src/apply.mjs`: explicit, guarded local application with saved-chain validation and a write-ahead journal.

### Worker execution and budgets

- `src/codex.mjs` and `src/capabilities.mjs`: restricted Codex processes and an offline effective-tool probe.
- `src/copilot.mjs` and `src/claude.mjs`: restricted Copilot and Claude Code processes and offline capability probes.
- `src/platforms.mjs`: explicit adapter selection with no platform fallback.
- `src/executor.mjs`: sequential role dispatch and orchestrator-owned execution state.
- `src/timing.mjs`: uncalibrated step/route time ranges from stage type and scoped source metadata, separate from configurable hard deadlines.

### Terminal entry points and reports

- `bin/agentic-commerce.mjs`: local `skills`/`tools` catalogs, `plan`, `inspect`, bounded `run`, and explicit `apply` commands.
- `bin/commerce`, `src/friendly-cli.mjs`, and `src/project-profile.mjs`: named Adobe workflow commands, inline setup and discovery questions, scoped project profiles, and checkout-bound latest-run selection.
- `src/friendly-report.mjs`: readable report rendering and automatic terminal/private Markdown output selection.
- `src/demo-project.mjs`: a fresh fictional Git checkout and saved read profile for presentations, without inference, fabricated run results, commits, or remotes.

### Dispatch and handoffs

The orchestrator creates canonical state. The planner never launches a worker, invokes a project runtime, or writes application files. Its outputs remain pending. The executor supports planning, review, and feature/fix patch proposals, resolving prerequisite artifacts to exact content hashes before each dispatch. Each role's model turns use fresh selected-platform processes, sequentially; the orchestrator services validated portable tool requests between turns. A topological wave remains a proposed dependency order, not proof of task execution or parallel safety.

Each task receives an explicit envelope:

| Contract field | Recorded meaning |
| --- | --- |
| Identity | Run/task identity, workflow, role, and attempt |
| Objective | The question or deliverable owned by this task |
| Inputs | Exact input references, repository snapshot, and selected skill hashes |
| Scope and capabilities | Permitted paths, environments, actions, and declared tools |
| Outputs and limits | Expected artifact types and budget limits |

Only the developer's implementation stage can plan `application.write`; its execution capability is `patch.propose` with optional read-only `patch.validate`. Investigation remains read-only. Candidate QA can receive `check.run` only for explicitly authorized configured checks. Without those commands its analysis remains static. Reviewers remain separate role contracts from implementation workers.

### Completion and blockers

Execution status and quality outcome remain separate. Planned artifacts have null revisions and pending status. Accepted worker outputs have content hashes and validated task/input identity; findings require citations within the supplied file manifest and line bounds, with line zero reserved for an empty file. Their conclusions still require judgment. A structural evidence-revision guard alone does not establish executed checks; broker command records carry the actual candidate-bound outcomes. Full application-delivery acceptance gates remain future work. A run finishes as `limited` or `findings`; a passing configured check does not establish complete application behavior.

For the read-only `planning` route (including friendly discovery), a validated `blocked` result records prerequisite gaps rather than stopping downstream analysis. Required artifacts, citations and integration registers still pass the ordinary validators before any handoff. The original blocked outcome and its questions/limitations are preserved; subsequent work planning and security analysis receive the exact artifact revisions. A completed route containing blocked results has execution status `completed` and quality `findings`, with unresolved prerequisites highlighted in reports. This does not establish implementation readiness. Missing or invalid artifacts, failed checks, execution errors, cancellation, deadlines and budgets retain their stopping behavior. Review/feature/fix blockers still stop downstream dispatch.

### Security activation and budgets

Unknown security risk produces a security-assessment task. Declared authentication, authorization, tenant, customer/payment data, untrusted input, credentials, or external-trust concerns require the security role. A contradictory `not-required` assessment is rejected. This depends on accurate declared inputs; automatic risk detection is not implemented.

The dispatch budget covers all model turns, including continuations after portable tool calls and authorized rework attempts. Planning consumes none; execution records every attempted dispatch before launch. `budget.maxToolCallsPerTask` defaults to three and bounds broker calls cumulatively for each stage across attempts. A budget equal to the stage count leaves no room for tool continuations or rework. Reported token usage is recorded per turn/task and aggregated, without a token-cost guarantee or token hard limit. Only explicit feature/fix limits of one or two authorize additional candidate rounds; zero disables rework. Estimates require evidence and human calibration.

## Domain and platform selection

### Terminal setup and discovery

The friendly terminal entry point offers `commerce demo`, `commerce setup`, `commerce adobe discovery|review|fix|feature`, `commerce status|report`, and separate `commerce apply`. Demo preparation creates its own new temporary Git checkout with fictional notes and a standalone JavaScript source fixture, stages only those generated files as a comparison baseline, saves a read profile, and previews the normal planning route. It never starts agents or produces scripted agent results/token counts. Existing checkouts and old demo records are not overwritten; real discovery still uses the ordinary confirmed execution path.

An ordinary interactive discovery command can begin without a profile, prompt for a checkout, complete the setup wizard, then continue the same command. Standalone setup remains available. Setup saves only the canonical checkout root, preferred platform, and exact readable file list in its Git metadata; it stores neither credentials nor write/test authorization. Explicit folder choices expand once with exclusions displayed; remembered files cannot become implicit directory scopes. Applicable repository instructions are also shown before consent. One-run source/platform overrides do not update the profile.

Friendly discovery maps to the existing planning route, including its requirements/design/backlog and default unknown-security assessment. Interactive questions collect a focus unless supplied positionally, plus optional integrations and known gaps/questions. Their answers are bound into the ordinary saved request as unverified user-reported discovery context; they cannot expand scope, change authorization, or establish verified access/runtime evidence. Secrets must not be collected.

Fix/feature commands prompt for a missing description and select existing replacement files for that run, then generate ordinary request contracts and invoke the same planner, executor, tools, candidate, and application guards. They authorize no project commands.

### Preview and report output

`--preview` validates current source and prints the route without inference or a saved run. Preview, `--yes`, and `--json` do not start inline setup or ask discovery questions; an existing profile is required. `--yes` skips the displayed consent prompt but requires explicit replacement targets for mutations. JSON output remains machine-readable with scope/progress on stderr.

Human workflow completion and `commerce report` render artifacts, integration gaps, findings, and reported usage. Automatic output prints the full report only when it is at most 6,000 UTF-8 bytes and 100 lines; otherwise it writes a private content-addressed `report-<hash>.md` under the saved run and prints a summary/path. `--output auto|terminal|file` overrides this selection for human workflow/report output and is incompatible with `--json`. Report files are derived local presentation artifacts, not authorization; they never overwrite application source or open an editor automatically. Native client skill or chat-command installation is not part of this entry point.

### Checkout-bound saved state

Project profiles and latest-run pointers use bounded private JSON under `stateDirectory(root)`, reject symlink metadata and foreign roots, and never write application source. Latest means the most recent friendly dispatch, including a failed run; older runs require an explicit UUID selector. Reports can label saved evidence historical after checkout drift, while application retains its original freshness and saved-chain checks. The executable is used through a temporary PATH setting or its explicit path, without installing packages or changing shell profiles.

### Independent domain and platform selectors

`domain` (`generic` or `adobe-commerce`) and `platform` (`codex`, `copilot`, or `claude`) are independent of workflow. `claude` selects Claude Code. Explicit CLI selectors override request JSON; absent selectors default to generic/codex. Effective choices are normalized into the saved config before request hashing and copied into task/run identity. The existing plan `client` field remains an output alias for platform; execution rejects inconsistent aliases rather than silently selecting an adapter. Saved-plan inspection preserves its recorded choices.

Generic tasks have no Commerce guidance. Adobe Commerce tasks carry common rules and only their role-specific rules. The full domain pack's version and content hash bind the plan, and resolved worker inputs bind the actual selected guidance. Changed or altered guidance is rejected before dispatch. The pack describes behavior beneath the request's permissions; it supplies no tools or authorization. Screenshot-defined Copilot tool lists remain client-specific reference material, and their local skills have not been imported.

The three platforms have distinct native-tool-disabled adapters and share the portable broker protocol. Copilot and Claude require explicit authentication variables before the CLI snapshots or saves a run. Unknown platforms and inconsistent persisted selectors are rejected; no adapter falls back to another platform. Copilot's native local-provider execution has been exercised; authenticated Copilot service execution remains unverified. Claude's process fixtures do not establish native CLI or authenticated compatibility. Planning and catalogs require neither the selected native CLI nor its credentials.

## Reusable skills and portable tools

### Skill selection

`node bin/agentic-commerce.mjs skills` and `node bin/agentic-commerce.mjs tools` list built-in metadata without model calls or repository inspection; `--domain` and `--platform` select the catalog context. Skills are standard module-relative `skills/<id>/SKILL.md` files. The loader accepts only its fixed built-in catalog, regular bounded UTF-8 files, and validated name/description frontmatter. It returns metadata without bodies for discovery and exact content hashes for revision integrity.

For `adobe-commerce`, `commerce-project-discovery` applies to orchestrator/technical-architect tasks; `commerce-integration-discovery` applies to orchestrator, technical architect, business analyst, project manager, developer, and QA; `commerce-development` applies only to developer implementation; and `commerce-security-review` applies only to activated security tasks. `magento-module-style` is optional for developer implementation, and `commerce-performance-triage` is optional for technical architects/developers. Select optional IDs with request `skills` or repeated CLI `--skill` flags, whose values override JSON selections. Validation rejects unknown/duplicate IDs, Commerce skills in the generic domain, and explicit skills with no compatible stage in the selected workflow. There is no keyword routing, personal skill import, global installation, or native client skill configuration. Plan/task metadata binds selected skills and tool definitions; worker inputs include bodies only for matching roles/stages. Edited definitions invalidate old plans. Saved runs predating these contracts must be regenerated.

### Broker turns and evidence

The shared turn protocol is JSON with `kind`, `inputRevision`, and either `call` for a `tool` turn or `result` for a final `result` turn. Tool calls name one declared capability and arguments. The orchestrator validates turn identity, capability, arguments, and remaining budgets, records its result, then builds a fresh revision-bound continuation input. Worker text cannot add tools or replace authorization.

Immutable per-turn input, response, tool-output, and usage records preserve the complete chain; application reconstructs that chain without replaying commands.

The initial broker capabilities are:

| Tool | Runtime boundary |
| --- | --- |
| `source.read` | Bounded line reads from the supplied immutable context; no host discovery |
| `source.search` | Bounded literal search in that same context |
| `patch.validate` | Authorized implementation developer only; validates replacements against scope and preimage hashes without writing |
| `check.run` | Candidate QA only, with explicit test authorization and request-configured command IDs |

Candidate-stage source tools see the exact candidate context; earlier stages see original source. Native Codex/Copilot/Claude tools remain disabled and independently probed before execution. The broker is application code owned by the orchestrator, rather than an MCP server or a relaxation of a native tool profile.

## Integration discovery and handoff

### Register contents

The existing Adobe Commerce profile stage produces an additional typed `integration-register` artifact; generic profiles keep their original contract. Every downstream Commerce task directly references the exact profile artifacts, including the register, without adding a stage, model dispatch, or tool. The role-bound integration skill directs discovery and subsequent BA/TA/PM/developer/QA work; reviewer and security guidance consumes the carried artifact without loading that skill.

The register records inspected coverage and its limits, identified systems and directional flows, ownership, contracts/mappings, acceptance criteria, and explicit unknowns/next actions with ownership and blocking status. It keeps three kinds of readiness separate:

| Dimension | Question | Evidence limit |
| --- | --- | --- |
| Implementation | What is observed for this flow in the supplied source? | Missing scoped source supports only a not-observed conclusion within that scope |
| Environment access | What access is requested, unknown, or evidenced for this environment? | An access request does not establish verified access |
| Runtime | What supplied evidence reports execution of the named flows? | Incomplete implementation, access, and untested runtime remain separate facts; historic reports do not establish current health |

Evidence references the supplied context and retains known dates, environments, and revisions. A reported access verification or runtime outcome requires supporting evidence and a known date; an untested runtime has no check date or tested flows. Historic supplied reports remain reported evidence and never become checks executed by this workflow. Logical authentication/credential references describe what an integration needs without retrieving or storing secret values. Missing ownership/access/contract facts and incomplete/failed flows require explicit gaps and follow-up actions rather than a readiness claim. An empty inventory must explain what was not observed in the inspected scope.

### Revision integrity and derived summaries

Typed register validation and artifact hashing preserve these distinctions through requirements, design, backlog, implementation, QA, and summaries. They validate the structure/provenance of supplied evidence, not current ERP reachability or truthful external claims. The source broker remains sufficient: discovery performs no credential reads, live connections, or additional runtime checks. Such work needs separately authorized capabilities and evidence. New skill and artifact contracts invalidate earlier saved plans/runs.

The register schema revision is bound into the plan and task inputs. Report dates accept valid ISO dates or timestamps without changing their precision. The executor derives an informational `integrations` summary, retaining coverage, separate status counts, all declared follow-ups, and open questions independently of PM free text. Run JSON and inspection expose it; inspection and application rederive it against the accepted original profile artifact/context and reject edited summaries. Original citations remain historical when a candidate changes their source. These counts never grant write permissions or establish live health, and unrelated integration gaps do not automatically block a scoped change.

`examples/integration-discovery.json` is a planning-only request over `examples/fixtures/integration-discovery.md`. Its fictional notes describe partial order export as reported, inventory implementation not observed, sandbox access requested, and a historic report with missing revision/runtime details. No real Commerce application, ERP endpoint, credential, or current runtime compatibility is established.

## Configured candidate checks

### Authorization and command selection

Feature/fix requests may supply up to three `checks` entries, each with a unique `id`, a nonempty `command` argv array, and optional `timeoutSeconds` from 1 to 60. `authorization.testExecution` must be true. The model can select only a configured ID, with no control over argv, cwd, or environment. Before candidate QA is dispatched, the orchestrator executes each configured check once automatically; broker `check.run` returns that cached result. A worker cannot omit a required check or silently repeat it. No configured checks means no project command runs, even when test execution is authorized.

Optional `scope.writePaths` is a nonempty subset of the source scope. Implementation results, candidate construction, and `patch.validate` all enforce it, allowing tests and runtime metadata to be supplied as read-only context. The configured-check example protects its existing test this way. Without this field the original scope remains the replacement boundary.

### Temporary workspace and evidence

Each command runs from a fresh temporary workspace containing only frozen scoped source and applicable `AGENTS.md`. HOME and TMPDIR are separate temporary directories, and the environment is minimal. Dependencies, vendor trees, credentials, original project environment, and Warden/Commerce services are not copied or started. Commands use direct argv spawning without shell interpolation, bounded output/deadline, cancellation, and process-group termination. The configured command and source it executes must be trusted: these controls are not an operating-system sandbox and do not isolate filesystem or network access. They do not make a standalone fixture check representative of a complete Commerce runtime.

Evidence records command, context/candidate revision, exit status, output, and timeout/truncation limits. A failed, blocked, or timed-out configured check prevents application of that candidate independently of model findings. Application verifies the immutable evidence chain and exact candidate without executing it again. Optional explicit acceptance criteria map to configured check IDs; QA returns typed candidate-bound coverage and evidence revisions. Unmapped or semantically unverified criteria cannot pass. Full runtime acceptance and safe resumption remain future work. The runnable `examples/feature-checks.json` uses only Node built-ins and the supplied synthetic source/test; its original source deliberately fails the requested behavior until the candidate fixes it. `examples/feature-rework.json` additionally opts into one revision round and explicit coverage.

Checks that change, remove, or link any copied source input are blocked even with exit code zero. Cancellation, timeout, and output overflow settle after at most a short termination grace, including when detached descendants hold capture pipes open; this does not claim confinement of escaped processes. Focused checks exercised role scopes, missing/failed evidence, protected test context, cumulative dispatches/usage, source drift, and saved broker transcript replay. Both installed native CLIs also completed a source-tool continuation against local synthetic providers with zero native tools and no cloud inference for this layer. Authenticated Copilot and representative Commerce runtime validation remain unverified.

## Snapshot and storage semantics

### Workspace identity

A candidate identity hashes the canonical local repository root, HEAD (or null for an unborn branch), Git index entries, and sorted tracked/non-ignored untracked file names, modes, and contents. Deleted tracked files are represented. Source contents are hashed in memory, not copied into run records. Symlink targets are recorded without following their content. Ignored files and external symlink-target changes are outside this candidate definition; version relevant inputs before relying on them as review evidence. Submodules are explicitly unsupported.

Snapshots are local identities, not portable commit hashes or an atomic filesystem snapshot. Generate them while the checkout is quiescent. The future executor needs an immutable checkout or isolated worktree for simultaneous review and QA.

### Persistence and interruption

Initial run files are created exclusively in a pending directory with restrictive permissions, then renamed together into the visible run directory. An interruption can leave an unpublished `.pending-*` directory. Execution creates its directory exclusively, writes immutable context/input/result files, and atomically replaces a canonical `state.json` whose event array grows at each transition. This single-execution boundary prevents a second writer or replay. An interrupted run can remain marked running and needs investigation, not automatic restart. `inspect` verifies the initial event/manifest digest, execution identity, and workspace fingerprint. This is not tamper-proof storage, power-loss durability, or worker resumption.

## Candidate proposals

### 1. Validate replacements and freeze the candidate

An authorized `feature` or `fix` run adds a replacement list to only the implementation result contract. Each entry has canonical `path`, `beforeHash`, and complete UTF-8 `content`. The orchestrator rejects aliases/traversal, files outside explicit scope, instruction files, duplicates, stale original hashes, no-op replacements, binary/lossy text, and candidate context above 64 KiB. Automatically included `AGENTS.md` files remain constraints. Existing files may become empty, but creation, deletion, renaming, and mode changes are not supported.

The orchestrator constructs a new frozen context and computes a candidate bundle identity from the original repository snapshot, original context revision, complete candidate context, and sorted before/after change records. This is a virtual bundle, not a Git commit or full-workspace snapshot. The proposal run leaves the original checkout unchanged. Immutable `candidate.json` and `candidate.patch` are saved before downstream dispatch; state records their revision, patch digest, changed paths, and `proposed` status. Patch generation uses full replacement hunks with Git-quoted paths and explicit missing-newline markers, with no model-controlled commands or external diff process.

### 2. Review the exact revision

Review, QA, security, and summary receive the candidate context plus original contents/hashes for comparison. Direct prerequisite references also include requirements/design for features and reproduction/investigation for fixes; feature closeout includes the work plan. The task input binds both candidate identity and actual supplied contents. Citation validation uses only current candidate paths/hashes, so an original-source citation for a changed file is rejected. A blocked implementation must return no replacements, and no downstream candidate work runs.

### 3. Rework only within the explicit limit

`src/rework.mjs` defines the execution contract, per-attempt identities, typed acceptance/finding dispositions, cumulative candidate gates, and shared round derivation. With a positive explicit rework limit, actionable independent findings or executed check failures can return work to implementation. All candidate stages rerun sequentially on the new revision. Implementation replacements are validated against the previous candidate, then merged into a cumulative proposal against the original snapshot; reverting a file removes its cumulative replacement. A repeated or fully reverted candidate is refused. Every inherited independent finding requires an ordered disposition with current source citations from its originating role. Missing coverage, material blockers, malformed contracts, unavailable checks, cancellation, drift, and exhausted budgets do not authorize revision.

Immutable first-attempt filenames are preserved; later stage/candidate/quality files use `.attempt-2` or `.attempt-3`. State keeps all candidate descriptors and gates, and reports distinguish historical gate evidence from an unassessed current candidate. Application derives the same required attempts from validated prior gates instead of trusting a saved task list. Changed execution contracts invalidate prior runs for application. No automatic worker or application resumption is added.

### 4. Inspect the saved proposal

`inspect` verifies the saved candidate identity and checks the saved patch digest against regeneration from that candidate. These are consistency checks within local trusted storage, not tamper-proof authorization. Patch application uses the separate explicit command described below. QA receives executed configured-check evidence when available and lists proposed checks/unverified criteria separately; completion stays limited/findings. Synthetic patch round-trip checks exercise path quoting, Unicode, empty contents, missing newlines, and Git executable-bit preservation.

A real Codex feature-proposal evaluation completed eight worker stages and produced a patch that passed `git apply --check`, with the synthetic source unchanged. Independent candidate review and QA analysis reported no actionable findings; runtime checks were not executed. An initial evaluation stopped at an unsupported effort estimate; the PM contract now explicitly permits an estimate-gap artifact when technical scope is defined. This historical evaluation predates bounded rework. Current runs retain original-source findings and immutable attempt history while independent dispositions determine unresolved candidate findings. The rework loop has fixture evidence; live-service revision-cycle validation remains unverified.

## Explicit local application

### 1. Validate the saved chain

`apply <saved-run> --check` performs read-only readiness validation. `apply <saved-run>` is the explicit instruction to update the original checkout. Neither invokes an AI client or project command. The run must be an authorized local feature/fix, completed in its canonical saved location, with current execution/workflow/domain/skill/tool contracts. Application reconstructs each task input and portable turn, exact cumulative dispatch/tool budgets, prerequisite artifacts, accepted result, candidate creation, artifact manifest, gates, usage totals, and quality outcome. The final candidate's implementation and every review/QA/security/summary result must be delivered without unresolved findings. Earlier rejected candidates remain historical evidence and cannot authorize the final candidate. Configured checks must have current successful evidence and configured criteria must have complete passing coverage; no checks means QA remains static analysis. Original-source findings remain in the run's quality outcome, and full delivery acceptance is not implied.

### 2. Check the checkout and journal each write

The complete original snapshot, collected context, target preimages, and path ancestors must match. The initial profile refuses protected configuration/dependency/schema/migration targets, symlinks, multiply linked files, and special modes. An exclusive repository metadata lock coordinates application processes.

Before the first write, a separate private journal stores original/replacement contents, modes, ownership, expected post snapshot, and ordered events. Replacements use exclusive same-directory temporary files, exact preimage/metadata checks, fsync, and rename; original permission bits/ownership are preserved. The index and unrelated staged, unstaged, and untracked content are never rewritten.

### 3. Verify the result and reconcile failures

After applying all files, the complete workspace must equal a precomputed snapshot using only the candidate replacement hashes. A completed repeat is idempotent only when that post snapshot matches and overlaying the original hashes reconstructs the original snapshot. Journal targets and quality are checked against the saved candidate. Historical execution records remain immutable; `inspect` reports the separate application status and snapshot currency.

On a caught failure, rollback restores only exact owned postimages with matching metadata. Concurrent content or metadata changes are preserved and recorded as recovery-required. A hard interruption can leave partially applied files, temporary files, a journal, and a lock; automatic retry/recovery is refused. Reconcile these records manually before further application. The lock does not coordinate editors or hostile local processes, and per-file rename is not a multi-file transaction or a power-loss durability guarantee.

Focused fixtures exercise source/index drift, saved-record corruption, required security, protected paths, permissions, hardlinks, rollback ownership, concurrent edits, process interruption, and replay. The previously generated real Codex proposal was also applied to its synthetic fixture: the index remained unchanged, inspection matched the recorded post snapshot, and repeat application returned already-applied. No additional worker calls or project tests were executed.

## Codex adapter boundary

The adapter uses `codex exec` with JSONL events and a strict final response contract. Only CLI 0.160.1 is exercised. It selects an explicit model and freezes that model's bundled catalog entry for both its offline probe and actual workers. The probe routes a synthetic request to a local unauthenticated provider, captures the effective tool list, and rejects any exposed tool or different resolved model. No credential headers or real task content enter the probe. The worker uses the same capability flags, selected model, and catalog digest. Unknown versions or `/etc/codex` managed configurations fail closed.

Workers start in fresh empty directories. Native command/image/external/delegation tools, plugins, hooks, memory, skill discovery, web search, and ambient user/project customization are disabled. Original HOME/CODEX_HOME values are preserved for saved CLI authentication; secrets and provider configuration are not inherited as environment variables. The model consumes supplied context and emits the portable JSON request/result response; only the orchestrator can execute a permitted broker call. The trusted CLI still has its own authentication, logging, and inference transport; this is a native model tool-capability boundary, not an operating-system container isolating the CLI itself. Unexpected native tool events also fail the run; that event guard is detection, not the enforcement mechanism. The local CLI and [official configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) informed the settings, with runtime probes establishing the exercised native tool roster.

The orchestrator copies only explicit snapshot-included files and applicable AGENTS.md constraints, excluding symlink paths and known sensitive path patterns. This does not scan arbitrary source text for credentials or protect against a hostile local process racing filesystem reads. Each task sees exact source and prerequisite hashes. Source equality is checked before dispatch begins and after execution; concurrent source changes produce a failed/stale run. Neither context-only review nor source equality supplies runtime/test proof.

## Copilot adapter boundary

The initial profile pins Linux, native CLI 1.0.105, and `gpt-6.1-sol`. Automatic CLI updates and model fallback are disabled. Every role gets a fresh empty working directory and temporary `COPILOT_HOME` with fixed settings. Existing user configuration and authentication files are not copied. Only the explicit `COPILOT_GITHUB_TOKEN` is forwarded for cloud authentication; all tokens and provider credentials are excluded from the offline probe. Local `/etc/github-copilot` managed configuration is rejected. Authenticated server-managed behavior has not been exercised.

An empty `--available-tools=` argument leaves tools enabled in this version. The exercised profile instead uses a nonempty unavailable tool name, then requires the effective request to contain no tools. This version-specific behavior is checked against a local Responses provider before dispatch and bound to a settings/argument content digest. The same explicit model and flags are used for workers; the adapter does not claim to freeze Copilot's cloud model catalog. Built-in skill metadata may be reported only with the known skills disabled; all reported MCP servers must be disabled. Custom instructions, hooks, memory, plugins/extensions, IDE connection, sync, and ambient provider configuration are disabled or absent in the fresh profile.

The worker receives the shared JSON turn contract over stdin. Literal `@` characters are JSON-escaped so task data cannot become automatic host-file attachments. The native transformed prompt must contain only the original prompt and its date prefix. The bounded JSONL parser rejects native tools, additional native calls/retries within one process, changed models, unexpected events, and reported edits; portable output is independently validated against the same task/input identity, declared tools, artifacts, and citation manifest as Codex. A broker continuation starts a separate budgeted worker process. A deadline or cancellation kills the process group and temporary state is removed after exit. These controls bound the model's capabilities; they do not isolate the trusted CLI from the host or establish authenticated service compatibility.

Focused verification exercised the installed CLI against a deterministic local provider: two sequential roles, zero advertised tools, exact prerequisite handoffs, recorded synthetic token usage, and unchanged source. Separate process fixtures exercised tool-event rejection, timeout, cancellation, and changed-profile rejection. No real Copilot inference was performed. Native saved-auth support and authenticated service validation remain follow-up work.

## Claude Code adapter boundary

The `claude` selector uses `src/claude.mjs`. The initial profile accepts Linux outside WSL with native Claude Code 2.1.286 or newer within 2.1.x and defaults to `claude-sonnet-4-6`. The exact detected version, selected model, and profile revision must match the successful local capability probe for the run. Unknown version ranges, changed profiles/models, unavailable capability checks, or any `/etc/claude-code` directory fail closed. Managed deployments are unsupported. This is a runtime gate, not a claim that each version in the accepted range has been exercised. No service model catalog is frozen and no platform/model fallback is requested.

Every broker turn starts a fresh `claude -p` process with temporary HOME, `CLAUDE_CONFIG_DIR`, and working directories. The invocation supplies `--bare`, empty settings sources, `--tools ''`, `--disallowedTools '*'`, strict empty MCP configuration, no session persistence, and a one-turn limit. Bare mode skips discovery of user/project customizations and subscription credentials. These behaviors are documented in [Claude Code's bare-mode guide](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode) and [CLI reference](https://code.claude.com/docs/en/cli-reference). AgenticCommerce supplies role skills as input data, with no native skill installation or import.

The user supplies local `ANTHROPIC_API_KEY`, but the child receives it only as `AGENTIC_COMMERCE_CLAUDE_KEY`. A fixed temporary Node `apiKeyHelper`, selected through explicit `--settings`, reads that variable and returns the key. Arguments and helper files contain no key value. The probe uses the same helper with a noncredential sentinel. Unlike directly configured API keys, helper-returned keys do not trigger server-managed settings retrieval, as documented under [platform availability](https://code.claude.com/docs/en/server-managed-settings#platform-availability). This keeps the supported unmanaged startup profile consistent; it does not establish managed deployment compatibility.

The loopback probe uses synthetic content and a synthetic key, with no real credentials, and records `probe: 'local-synthetic-key-provider'`. It verifies the effective native request's exact model and empty tool roster before project data is dispatched. The bounded event parser rejects native tool activity, unexpected events, extra native model turns, changed models, failed results, and invalid portable output. The orchestrator retains authority over every declared broker call and validates the same revision-bound source, artifacts, candidates, budgets, and integration register as other adapters. Usage normalizes reported input, cache-read input, and cache-creation input into input totals and retains reported output tokens for terminal/state accounting. All four counters must be explicit valid nonnegative safe integers; otherwise usage is unavailable, without substituting zero for missing cache fields. No billed-cost estimate is displayed.

Claude Code is not installed in this workspace. Deterministic process fixtures exercise parser, environment, capability, and lifecycle behavior, but cannot validate actual native flags, server transport, or account access. Native loopback and authenticated execution remain unverified; execution cannot bypass the required probe. Temporary configuration and disabled model tools are not an OS or network sandbox around the trusted CLI. No CLI installation or update is performed.

## Delivery sequence

1. Planning foundation: implemented local contracts and CLI.
2. Codex context-only planning/review: implemented explicit source bundles, tool-roster checks, immutable artifacts, and bounded sequential role dispatch. Exercise new compatible configurations before claiming support.
3. Feature/fix patch proposals and explicit application: implemented replacement validation, separate reviewer/QA/security analysis, and guarded application of the same candidate.
4. Reusable Commerce skills and portable tools: built-in role/stage selection, immutable context/patch tools, configured candidate checks, and recorded turn/evidence validation. Representative Commerce runtime validation remains.
5. Explicit configured-check acceptance coverage and opt-in bounded rework: implemented with immutable attempts, fresh candidate evidence, independent finding dispositions, and saved-chain validation. Complete runtime acceptance and safe worker resumption remain.
6. Evaluate feature, PHP defect, GraphQL/frontend, missing requirements, security, failed QA, stale snapshots, interruption, and exhausted rework scenarios on synthetic Commerce data.

Repository creation, commits, pushes, issue publication, deployment, and production operations are not executor capabilities. Compatibility, speed, and cost claims need measured evidence from exercised configurations.
