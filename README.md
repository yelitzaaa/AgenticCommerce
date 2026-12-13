# AgenticCommerce

[![CI](https://github.com/yelitzaaa/AgenticCommerce/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yelitzaaa/AgenticCommerce/actions/workflows/ci.yml)

Coordinated developer workflows with optional Adobe Commerce guidance and **Codex as the default execution client**, plus Copilot and Claude Code adapters.

AgenticCommerce takes a bounded development request through the relevant specialist roles: business analysis, architecture, planning, development, independent code review, QA, and security. An orchestrator owns routing and canonical run state.

**Current status: planning, review, bounded patch proposals, configured checks, and explicit local application.** Feature/fix runs save an unapplied patch with independent analysis of its candidate. A separate `apply` command can update the original checkout after validation. Completed runs report limited analysis or findings, never verified application delivery.

For the limited pilot, start with the [pilot guide](docs/pilot.md): no-model onboarding, platform profiles, reviewed proposals, troubleshooting, and feedback. Linux/Node 22 is the pilot reference environment; macOS/Windows native worker execution remains unverified. Commerce runtime integration and live ERP validation are deferred. Explicit acceptance coverage and opt-in bounded rework are available; the new rework loop has fixture evidence rather than a live-service demonstration.

## How a feature moves through the team

```mermaid
flowchart TD
    O["Approved request and exact source files"] --> P["Project profile"]
    P --> B["Requirements, design and work plan"]
    B --> D["Implementation proposal"]
    D --> C["Saved candidate patch"]
    C --> V["Independent review and QA<br/>Security when activated"]
    V --> R["Saved candidate and review/check evidence"]
    R -. "Separate explicit apply command" .-> A["Validate saved run and checkout"]
    A -- "Passing application guards" --> W["Apply candidate to original checkout"]
```

The arrows show artifact handoffs in the **feature** route. The orchestrator dispatches roles sequentially through the selected AI client, with reusable skills and a scoped tool broker. Configured checks run before QA only when explicitly authorized and supplied; otherwise QA is static analysis. An explicitly enabled rework limit permits up to two additional candidate rounds with fresh evidence.

Planning, review, investigation, and other requests use their own [workflow routes](#workflows). The CLI validates the request, generates task envelopes and dependency waves, fingerprints the Git workspace, and saves run records; a planned stage is not evidence that it executed.

| Step | What you receive | Effect on application source |
| --- | --- | --- |
| Preview or plan | Scope, roles, dependencies, and expected artifacts | No changes or model calls |
| Run | Saved role artifacts; feature/fix runs also produce a candidate patch | Original checkout stays unchanged |
| Apply | Validated candidate written to its original checkout | Requires the separate explicit command and passing saved-evidence/snapshot checks |

## Quick start

### 1. Preview without model calls

Requires Node.js 22 or newer and Git. No npm dependencies or global package installation are needed. Start with a preview that needs no AI client, authentication, or model calls:

```bash
git clone https://github.com/yelitzaaa/AgenticCommerce.git
cd AgenticCommerce
export PATH="$PWD/bin:$PATH"
commerce demo --preview
```

If you already have a checkout, start from its root and run the last two commands. This creates a fictional project and previews its workflow without running agents or producing an execution report.

### 2. Try the guided demo

For the guided terminal demo, run:

```bash
commerce demo
```

It offers guided discovery, preview, or finish. Guided discovery asks a few questions and shows the scope before asking for permission to use real agents. Real execution requires a supported AI client and its authentication; see [platform setup](docs/adobe-commerce-workflow.md#1-choose-a-platform). The command uses the demo project directly; you do not need to change folders. The [presenter walkthrough](docs/demo.md) includes a five-minute script, an optional live run/change proposal, and a saved-report fallback.

### 3. Use your own project

To use your own Commerce project, enable the friendly command from this checkout and start discovery setup:

```bash
export PATH="$PWD/bin:$PATH"
commerce adobe discovery
```

The terminal asks for your Commerce checkout, AI platform, and a small approved source scope when setup is missing. It then asks what discovery should focus on, which integrations matter, and what gaps or questions you already know about. Review the scope, permissions, and platform usage notice before starting agents. On later runs, use the command from your Commerce checkout; `commerce setup` remains available to change remembered setup.

Demo follow-up commands include `--repo` with the generated checkout, so you can run them from any folder. Without `--repo`, ordinary commands use your current checkout; they do not select the last demo automatically.

### Read reports and scope permissions

Results appear in the terminal when short. Longer reports are saved as private Markdown under the run's Git metadata, with a summary and file path printed in the terminal. You can read the latest report again or choose where it appears:

```bash
commerce report
commerce report --output terminal
commerce report --output file
```

Discovery answers are saved as unverified user-reported context, not proof of access or runtime health. Never enter passwords or keys. `commerce adobe review`, `commerce adobe fix`, and `commerce adobe feature` use the same engine; fix/feature asks for a description if omitted, selects replacement files for that run, and saves an unapplied proposal. `commerce status` and `commerce apply --check` use the latest saved friendly run. Setup changes only local Git metadata; it stores no credentials or test/write authorization. The PATH setting lasts for this terminal; no package or global command is installed.

For a no-model preview after setup, use `commerce adobe discovery --preview`. Preview and automation modes (`--yes` or `--json`) do not ask discovery questions or start inline setup; configure the project first. `--output auto|terminal|file` controls human reports on workflow runs and `commerce report`; it cannot be combined with `--json`.

### Follow execution and timing

Before execution, one concise confirmation shows the exact source, planned team, rough total estimate, permissions, and budgets. Add `--verbose` for per-step estimates, skills, available tools, and expected artifacts. During execution, actual worker turns, broker tool calls, saved artifacts, step outcomes, and reported token usage remain visible. Listed tools are permissions rather than evidence that a tool was called.

Each step also shows a **rough, uncalibrated time range**, calculated from its type and the approved source size. These estimates are separate from hard deadlines. The friendly commands choose a total run deadline from the estimated upper range plus 30 seconds, bounded to 300–600 seconds; each step defaults to a 180-second deadline within the remaining run time. Override these with `--timeout-seconds 600 --step-timeout-seconds 240`. A timing notice appears when an estimated upper range exceeds the selected budget. Live activity reports validated model session/response events and approved source targets for tool calls; step completion reports actual elapsed time. No model reasoning or response text is printed by these activity events.

Interactive terminal output uses bordered sections and a short line-by-line reveal. Each running step gets a clear numbered heading, worker and timing; native activity updates one loading line with elapsed time. Tool calls, tokens and the step outcome stay beneath that heading. Add `--verbose` to discovery or demo for the full runtime log, or `--no-animate` for immediate, static activity. Pipes and JSON output remain plain and immediate; token/progress messages stay on stderr.

For a complete walkthrough against your own checkout, see [Use the Adobe Commerce workflow](docs/adobe-commerce-workflow.md): platform setup, request templates, integration discovery, token reporting, configured checks, and reviewed patch application.

### Use an explicit request file

The existing file-based interface remains available for explicit requests and configured checks:

```bash
node bin/agentic-commerce.mjs --help
node bin/agentic-commerce.mjs plan examples/feature.json --repo .
node bin/agentic-commerce.mjs plan examples/feature.json --repo . --save
```

The example is synthetic. `--repo .` demonstrates fingerprinting this repository; it does not make this repository an Adobe Commerce application. To plan against a real checkout, point `--repo` at that checkout and adjust the request and scoped paths first.

Plans print JSON to stdout. `--save` stores `run.json` and an initial `events.jsonl` record under `<git-directory>/agentic-commerce/<run-id>/`; the location prints to stderr. These records stay outside application source and are not included in ordinary Git commits. Requests can contain private project information, so keep the records local.

## Select domain and AI platform

Workflow, domain, and AI platform are separate selections. `workflow` in request JSON determines which roles participate. `domain` adds role guidance. `platform` selects the intended execution adapter.

```bash
node bin/agentic-commerce.mjs plan examples/feature.json --repo . --domain adobe-commerce --platform copilot
node bin/agentic-commerce.mjs plan examples/integration-discovery.json --repo . --domain adobe-commerce --platform claude
node bin/agentic-commerce.mjs run examples/review.json --repo . --domain generic --platform codex
```

The same selectors can be saved in request JSON:

```json
{
  "domain": "adobe-commerce",
  "platform": "codex"
}
```

These fields accompany the existing request fields. CLI values override JSON. If omitted from both, defaults are `generic` and `codex`. Supported domains are `generic` and `adobe-commerce`; platform selectors are `codex`, `copilot`, and `claude` (Claude Code). Each platform selects its own adapter. There is no fallback to another platform. Planning and catalogs work without the selected platform's CLI or credentials; execution requires its adapter's prerequisites.

| Platform | Execution evidence | Still unverified |
| --- | --- | --- |
| Codex (default) | Exercised against its authenticated service | Representative Commerce runtime compatibility |
| Copilot | Installed native CLI exercised with a synthetic local provider | Authenticated Copilot service execution |
| Claude Code | Deterministic process fixtures | Native CLI and authenticated service compatibility |

Adobe Commerce guidance is adapted from the user's local agent setup: verify actual runtime/schema/frontend facts, use Warden guidance only for a verified Warden project, preserve separate developer/reviewer responsibilities, and examine relevant authorization/cache boundaries. Only common guidance and the selected role's guidance enter each worker input. This is project guidance, not proof of Adobe compatibility. Local Copilot agent files and skills are not automatically imported or executed.

Effective selectors and the domain guidance content revision are recorded before input hashing. Changed selections or guidance require fresh inputs. They preserve the selected workflow's scope and permissions. `inspect` reports persisted choices and does not accept replacement selectors.

## Select reusable skills and tools

List the built-in capabilities without reading a checkout or calling a model:

```bash
node bin/agentic-commerce.mjs skills --domain adobe-commerce --platform codex
node bin/agentic-commerce.mjs tools --domain adobe-commerce --platform copilot
node bin/agentic-commerce.mjs skills --domain adobe-commerce --platform claude
```

The shared `skills/<id>/SKILL.md` packages are independent of the AI platform. Adobe Commerce selects these defaults only for matching roles:

| Skill | Selected for |
| --- | --- |
| `commerce-project-discovery` | Orchestrator and technical architect |
| `commerce-integration-discovery` | Orchestrator, technical architect, BA, PM, developer, and QA |
| `commerce-development` | Developer's implementation stage |
| `commerce-security-review` | Activated security role |
| `magento-module-style` | Optional; developer's implementation stage |
| `commerce-performance-triage` | Optional; technical architect and developer |

Enable optional skills in request JSON with `"skills": ["magento-module-style"]`, or repeat `--skill` on `plan`/`run`:

```bash
node bin/agentic-commerce.mjs plan examples/feature-proposal.json --repo . --domain adobe-commerce --platform codex --skill magento-module-style --skill commerce-performance-triage
```

CLI skill selections override the JSON selection. Unknown, duplicate, wrong-domain, or workflow-incompatible selections are rejected. Generic tasks have no automatic Commerce skills. Catalog metadata and task-selected skill content hashes are bound into the plan; only matching skill bodies enter a worker's input. Skills are loaded by AgenticCommerce, with no global installation or import of personal Codex/Copilot/Claude files. Changed skill or tool definitions require a fresh plan/run; regenerate older saved runs after these contract changes.

The portable broker exposes `source.read` and literal `source.search` over the immutable supplied context, `patch.validate` only for an authorized implementation developer, and `check.run` only for authorized candidate QA with configured checks. None of these tools grants arbitrary host discovery or command selection by the model. Native Codex/Copilot/Claude tools remain disabled, with a local effective-tool probe required before execution. Workers request broker calls through a validated JSON turn protocol; the orchestrator executes permitted calls and supplies recorded results.

`budget.maxToolCallsPerTask` defaults to `3`. Every model turn, including a continuation after a tool response, consumes `budget.maxTaskDispatches`. Increase the dispatch budget above the stage count to allow tool continuations. The broker cannot expand workflow permissions or start automatic rework.

## Discover integration readiness

Adobe Commerce's profile stage also produces a structured `integration-register`, carried by exact artifact revision into downstream tasks. It inventories evidenced systems and directional flows, such as ERP order export and inventory import, while keeping **implementation, environment access, and runtime evidence separate**. The integration skill loads automatically for discovery, requirements, design, planning, development, and QA; reviewer/security tasks receive the carried register through their prerequisite artifacts. This adds no worker stage or new tool.

```bash
node bin/agentic-commerce.mjs plan examples/integration-discovery.json --repo . --domain adobe-commerce --platform codex
node bin/agentic-commerce.mjs run examples/integration-discovery.json --repo . --domain adobe-commerce --platform codex
```

The synthetic example scopes only sanitized notes and authorizes no application changes or tests. It records a reported partial ERP order export, inventory implementation not observed in the supplied scope, a pending sandbox access request, and a historic supplied check report. Missing code does not prove project-wide absence; an access request does not prove access works; a supplied report does not establish current runtime verification.

Register evidence identifies the supplied source and known date/environment/revision. Contracts, mappings, acceptance criteria, owners, and gaps stay explicit, with next actions and blocking status. Credential references use logical names only. Discovery reads scoped documents/source; it does not retrieve credentials or contact ERP/other endpoints. Generic workflows retain their existing artifacts. Changed skill/artifact contracts require fresh plans and runs.

The terminal reports observed system/flow counts, blocking actions, and unknowns. The JSON result and `inspect` include an `integrations` summary with separate status counts, coverage limits, follow-ups with owners, and open questions. Summaries are rederived from the saved register, so a PM summary cannot silently erase its gaps. These records describe supplied evidence; they do not certify current readiness or automatically block unrelated code changes. Report dates retain their original date-only or timestamp precision.

The full register is the JSON content of the `integration-register` artifact in `<saved-run>/execution/profile.result.json`. Use `node bin/agentic-commerce.mjs inspect <saved-run>` to review its summary after a run.

## Run Codex roles

Requires an authenticated **Codex CLI 0.160.1**. This version is the only exercised capability profile. No SDK or npm installation is needed for the project.

```bash
node bin/agentic-commerce.mjs run examples/review.json --repo .
```

Execution supports `planning`, `review`, and `feature`/`fix` patch proposals. Unlike a plan's directory scopes, a run's `scope.paths` must list individual existing files. Applicable `AGENTS.md` files are included as constraints. Symlinks, binary or lossy UTF-8 files, ignored/unversioned inputs outside the Git snapshot, sensitive configuration paths, and source context above 64 KiB are rejected. Ordinary non-ignored untracked files can be supplied. Review the selected files for private information before sending them to Codex: path exclusions do not detect secrets embedded in source.

Every role receives a frozen source bundle and exact prerequisite artifact revisions. The adapter uses a fresh working directory, disables native tools and ambient customization, and first probes the effective native model tool roster against an unauthenticated local endpoint. Any exposed native tool blocks execution. The probe and real worker use the same explicit model and bundled model metadata. The portable broker handles only the task's separately declared tools. Model selection defaults to the bundled catalog's highest-priority entry; `--model <bundled-model-id>` selects another entry only if it passes the capability check.

The advanced `run` command defaults to a 180-second total deadline. `--timeout-seconds` sets it up to 600 seconds, and `--step-timeout-seconds` sets each step's deadline (default 180 seconds, maximum 600), always bounded by the remaining run time. Friendly commands calculate their default total deadline as described above. Dispatch counts are enforced, token usage is recorded when reported, and the orchestrator never retries. Ctrl+C cancels the active worker. Existing saved CLI authentication is used for Codex; provider keys and other ambient credentials are not forwarded through its worker environment. Normal platform usage applies to real worker calls; capability probes make no external model call.

During `run`, stderr shows each agent's loaded skills, reported input/output tokens after every model turn, running totals, and a final summary even on failure or cancellation. Tool continuations count as separate model turns. Missing reports appear as unavailable, and incomplete totals are labelled partial with the number of reported turns. Input usage includes the prompt, selected skills, source context, and history; the providers do not supply a separate token breakdown per skill. These are reported token counts, not billing costs or estimates. Stdout remains the JSON run result. Planning and catalog commands make no model calls.

```text
Running: profile (orchestrator) | skills: commerce-project-discovery
Tokens: profile turn 1 | 1,200 input + 80 output = 1,280 total
Run tokens so far: 1,200 input + 80 output = 1,280 total (1/1 turns reported)
```

## Run Copilot roles

The initial Copilot adapter requires **Linux, Copilot CLI 1.0.105, and model `gpt-6.1-sol`**. Other versions, operating systems, models, and local managed configuration are not yet supported. There is no package installation or update performed by AgenticCommerce.

Supply `COPILOT_GITHUB_TOKEN` through your local shell or credential manager. This is the one explicit authentication variable forwarded to Copilot. `GH_TOKEN`, `GITHUB_TOKEN`, saved authentication files, personal agents, and personal skills are not imported. See [GitHub's programmatic authentication documentation](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference). Do not put a token in request JSON or chat.

```bash
read -rsp 'Copilot token: ' COPILOT_GITHUB_TOKEN
export COPILOT_GITHUB_TOKEN
node bin/agentic-commerce.mjs run examples/review.json --repo . --domain adobe-commerce --platform copilot
unset COPILOT_GITHUB_TOKEN
```

A missing token exits before snapshotting or saving a CLI run. Each model turn uses a fresh temporary Copilot configuration directory and working directory. Hooks, MCP servers, native built-in skills, ambient instructions, memory, session sync, IDE connection, and auto-updates are disabled; AgenticCommerce supplies its selected skill bodies explicitly. The adapter first verifies an empty native model-facing tool list using the same flags against a local unauthenticated provider; the token is excluded from that probe. Literal file mentions in supplied JSON are escaped to prevent automatic attachments. Unexpected events, changed models, additional model calls within one process, or reported file edits fail the run. Broker continuations use separate budgeted processes. Native transport behavior against the authenticated Copilot service still needs verification; the local-provider check does not establish account access or cloud compatibility.

Copilot uses the same scoped inputs, prerequisite hashes, output validation, run state, deadlines, and limited quality outcomes as Codex. These adapters are not operating-system sandboxes for the trusted CLI processes. Review selected source contents before sending them to the selected platform.

## Run Claude Code roles

Use `--platform claude`. The initial profile accepts **Linux outside WSL and Claude Code 2.1.286 or newer within 2.1.x**, with default model `claude-sonnet-4-6`. Managed deployments are unsupported; an existing `/etc/claude-code` directory blocks execution. AgenticCommerce requires an explicit local `ANTHROPIC_API_KEY`; its bare-mode invocation does not use a Claude subscription login. See the [official bare-mode documentation](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode). Supply the key locally through your shell or credential manager, never request JSON or chat.

```bash
read -rsp 'Anthropic API key: ' ANTHROPIC_API_KEY
export ANTHROPIC_API_KEY
node bin/agentic-commerce.mjs run examples/review.json --repo . --domain adobe-commerce --platform claude
unset ANTHROPIC_API_KEY
```

Each turn starts a fresh process with temporary HOME, Claude configuration, and working directories. The profile uses `--bare`, no settings sources, an empty built-in tool list, a deny-all tool rule, strict empty MCP configuration, no session persistence, and one native turn. These controls follow the [official CLI flag reference](https://code.claude.com/docs/en/cli-reference); the shared skills and broker remain supplied by AgenticCommerce. The adapter passes the supplied key to a fixed temporary `apiKeyHelper` through a dedicated child environment variable, without placing the key in arguments or files. Helper-returned keys do not trigger Claude's server-managed settings fetch, keeping probe and worker startup consistent within this unmanaged profile. See [server-managed platform availability](https://code.claude.com/docs/en/server-managed-settings#platform-availability). Before real dispatch, a synthetic loopback probe must verify the exact CLI version/profile/model and an empty model-facing native tool roster. The probe receives no user credential or project source. No platform or model fallback is requested.

**Native Claude compatibility is unverified in this workspace:** Claude Code is not installed here. Deterministic process fixtures cover adapter behavior; they do not prove the documented flags work in an installed native CLI or that an account can use the model. A failed or unavailable native capability probe blocks execution. AgenticCommerce performs no CLI installation or update, and does not freeze Anthropic's service model catalog. Claude uses the same Commerce skills, integration register, permission checks, saved evidence, and stderr token reporting as the other platforms. Input totals include cache-read and cache-creation input; missing or invalid input, output, or either cache counter makes usage unavailable rather than assuming zero. Authenticated execution remains to be validated.

## Propose a feature or fix

The runnable synthetic example requests a back-order label in one small JavaScript function:

```bash
node bin/agentic-commerce.mjs run examples/feature-proposal.json --repo . --platform codex --timeout-seconds 300
```

This dispatches eight worker stages, including an independent code reviewer and QA analysis. Add `--domain adobe-commerce` to include the Commerce guidance pack; the fixture itself is not an Adobe Commerce application. Normal selected-platform usage applies to each worker call.

Feature/fix requests require `authorization.applicationChanges: true`. The implementation worker can return complete replacements for explicit existing files, with their exact original hashes, and can ask `patch.validate` to check a proposal without writing it. It cannot create/delete files, replace `AGENTS.md`, execute commands, or write the checkout. The orchestrator validates replacements and saves `candidate.json` and `candidate.patch` under the run's `execution/` directory.

Review, QA, activated security, and closeout receive the same candidate revision, replacement contents, original preimages, and exact requirement/design or reproduction/investigation artifact revisions. Findings cite candidate hashes; line `0` is reserved for an empty file. QA describes coverage, executed configured-check evidence when available, proposed checks, and unverified criteria. Without configured checks, QA is static analysis and no project tests run. The run remains `limited` or `findings`.

The CLI prints `candidate.patch`, `candidate.revision`, and changed paths in its result. Review the patch before choosing to apply it.

## Run configured candidate checks

Feature/fix requests can authorize up to three exact commands through `authorization.testExecution: true` and a `checks` array:

```json
{
  "checks": [
    {
      "id": "stock-status",
      "command": ["node", "--test", "examples/fixtures/stock-status.check.mjs"],
      "timeoutSeconds": 15
    }
  ]
}
```

These fields accompany a complete request, including explicit scope and authorization. Optional `scope.writePaths` restricts replacements to a subset of `scope.paths`; other supplied files remain read-only context. Without it, the original path scope also defines permitted replacements. The self-contained example includes both source and test in scope and allows replacements only for the source:

```bash
node bin/agentic-commerce.mjs plan examples/feature-checks.json --repo .
node bin/agentic-commerce.mjs run examples/feature-checks.json --repo . --platform codex --timeout-seconds 300
```

Its original fixture intentionally fails the specified behavior; checks run against the proposed candidate. Each configured command runs automatically once per candidate revision before QA, and QA can retrieve the cached evidence through `check.run`. The model cannot omit a configured check, change its argv, or silently rerun it. A failed, blocked, or timed-out required check blocks application of that candidate independently of the model's conclusion.

Each check receives a temporary copy containing only scoped source and applicable `AGENTS.md`, plus separate temporary HOME/TMPDIR and a minimal environment. Changing or removing those source inputs blocks the check; temporary test artifacts may be created separately. Dependencies, vendor trees, credentials, project environment, and a Commerce/Warden runtime are not imported. Commands are spawned without shell interpolation and limited to configured time/output bounds. This is for explicitly trusted commands and code: it is not an operating-system sandbox, and filesystem/network access by that code is not isolated. A self-contained Node check does not validate Adobe Commerce compatibility.

## Acceptance coverage and bounded rework

Feature/fix requests can supply explicit `acceptanceCriteria`: each entry has a unique `id`, a `description`, and ordered `checkIds` naming configured checks. QA must return coverage for every criterion on the current candidate, with exact executed evidence revisions. A criterion can pass only with mapped successful checks and QA's assessment that they cover it. Empty mappings remain unverified and prevent application; omitted criteria mean acceptance coverage is not configured. Passing scoped checks never establishes complete Commerce delivery acceptance.

`budget.maxReworkRounds: 0` disables rework. Explicitly selecting `1` or `2` permits that many additional candidate rounds after actionable independent review/QA/security findings or executed check failures. The orchestrator supplies stable finding IDs, prior gate evidence, and bounded check-output previews to the implementation worker. New replacements use the current candidate's hashes; unchanged earlier changes are retained in the cumulative patch against the original checkout. Repeated or empty cumulative candidates are refused.

Each changed candidate receives fresh independent review, QA, activated security, and closeout. The originating independent role must disposition every inherited finding with current source evidence. Check evidence is never reused across candidate revisions. Dispatches, per-stage broker calls, usage, and the run deadline remain cumulative. Material blockers, missing coverage, invalid output, unavailable/timed-out checks, cancellation, source drift, and budget exhaustion stop execution; they do not trigger automatic retries. Exhausted rework leaves a blocked, unapplied proposal.

Friendly commands expose the same opt-in without granting project-command permission:

```bash
commerce adobe fix "Orders are exported twice" --rework-rounds 1
```

For explicit criteria and configured checks, preview the synthetic advanced request:

```bash
node bin/agentic-commerce.mjs plan examples/feature-rework.json --repo .
```

Executing that request uses real selected-platform inference and its configured synthetic check; the preview does neither. Saved `candidate.json`/`.patch` and stage files remain the first attempt. Later attempts use `.attempt-2` and `.attempt-3` filenames. `quality*.json` preserves each gate, while inspection/reports identify the current candidate and any historical gate. Application reconstructs the exact authorized rounds and validates saved evidence without rerunning workers or commands. Older saved execution contracts require a fresh run before application. Interrupted runs still cannot resume automatically.

## Apply a reviewed candidate

Use the saved run directory printed by `run`:

```bash
node bin/agentic-commerce.mjs apply /path/to/saved-run --check
node bin/agentic-commerce.mjs apply /path/to/saved-run
node bin/agentic-commerce.mjs inspect /path/to/saved-run
```

`--check` validates readiness without creating application state or changing source. The explicit `apply` command updates only the saved candidate's existing files in its original local checkout. It makes no worker calls and executes no project commands or tests. Platform/domain overrides are unavailable for saved-run application.

Application reconstructs the saved task chain and candidate, verifies per-turn input/response/tool records, usage and artifact hashes, requires clear independent candidate review and QA plus activated security, and checks the complete original workspace snapshot. Configured-check evidence must match the exact candidate and report success; application validates saved evidence without rerunning commands. Original-source findings remain recorded; candidate-stage findings block application. Applying code does not establish acceptance coverage beyond the recorded checks or convert static QA analysis into test evidence.

This first application profile supports ordinary source files. It refuses symlinks, hardlinks, special modes, dependency manifests/lockfiles, database schemas/migrations, and known deployment/configuration paths, including Commerce cloud and `app/etc` configuration. Protected changes require separately scoped support. Source contents, permissions, ownership, the Git index, and unrelated existing dirty work are checked and preserved as applicable; there is no staging, commit, or push.

An application journal under `<saved-run>/application/` records preimages, modes, target progress, and before/after snapshots. Treat it as private source data. A successful repeat reports `already-applied` only while the complete recorded post-application state matches. Later edits prevent replay. `inspect` reports application status and whether the applied snapshot remains current.

Handled failures restore only files still equal to this application's own output. Concurrent edits survive and produce `recovery-required`. Interrupted applications retain their journal and repository lock and require manual reconciliation; automatic recovery/resume is not implemented. Do not remove an active process's lock. File replacements are individually atomic; the advisory lock coordinates AgenticCommerce processes and does not make a multi-file filesystem transaction.

The saved `.patch` also remains available for manual review or Git tooling. Git patches preserve the executable bit; full filesystem permission bits during manual `git apply` depend on Git and the applying process's umask.

The saved run's `execution/` directory contains selected source contents, task inputs, result artifacts, usage, and an atomic `state.json` with ordered events. Keep these files local. In discovery/planning, validated blocked artifacts carry unresolved prerequisites into the remaining analysis, including the work plan and security review. The original blocked outcomes remain saved; the run completes with quality `findings`, without claiming implementation readiness. Missing/invalid artifacts, failed checks, execution errors, deadlines, budgets, cancellation, and blockers in review/feature/fix still stop dispatch. A changed repository invalidates the run. Interrupted runs cannot be restarted automatically; generate a new run. Findings cannot trigger fixes.

Check whether a saved plan still matches its workspace:

```bash
node bin/agentic-commerce.mjs inspect /path/printed/by/the/save/command
```

An index, included source-content, file-mode, or HEAD change requires a fresh plan, except for the exact recorded candidate application. `inspect` also reports saved execution/application status; worker resumption is future work.

## Workflows

Choose the route explicitly in the request JSON. Natural-language routing is future work; embedded instructions in documents cannot grant permissions.

| Workflow | Planned result | Application changes |
| --- | --- | --- |
| `feature` | Requirements, design, backlog, implementation, review, QA, summary | Must be explicitly authorized |
| `planning` | Requirements, design, backlog, estimate | Excluded |
| `investigate` | Reproduction, investigation, proposed fix | Excluded |
| `fix` | Reproduction, investigation, implementation, review, QA | Must be explicitly authorized |
| `review` | Independent findings | Excluded |
| `audit` | Architecture findings, code review, remediation summary | Excluded |
| `clarify` | Requirements and open questions | Excluded |

These are six workflow families, with separate investigation and implementation routes for bugs. Every route begins with project-profile discovery. Security is added for declared risk or an unknown assessment. `planning` and `clarify` can omit `--repo` for a new-project proposal; saving repository-free proposals is not implemented yet.

`authorization.testExecution` permits configured candidate checks only when a request supplies them for feature/fix QA. Authorization alone runs no commands. `feature` and `fix` execution produce proposals; application requires the separate explicit command. File creation/deletion and delivery acceptance are not implemented.

## Development

The CLI uses standard Node.js modules. Tests use `node:test`. For a focused boundary check:

```bash
node --test --test-name-pattern='read-only|security|snapshot|stale' test/planner.test.mjs
node --test test/executor.test.mjs
node --test test/selectors.test.mjs
node --test test/copilot.test.mjs
node --test test/claude.test.mjs
node --test test/candidate.test.mjs
node --test test/apply.test.mjs
node --test test/skills.test.mjs
```

The [CI workflow](.github/workflows/ci.yml) runs `node --test test/*.test.mjs` on pushes and pull requests using Linux/Node 22. It needs no project dependency installation or model credentials. Native-client tests skip when the required executable/profile is absent; a CI pass does not establish authenticated adapter or Commerce runtime compatibility. Check the actual hosted run before reporting CI as passing.

See [architecture and roadmap](docs/architecture.md) for contracts and limitations. Remaining delivery work includes complete runtime acceptance, safe resume, and validation against a real Commerce runtime.

## License

AgenticCommerce is available under the [MIT License](LICENSE).
