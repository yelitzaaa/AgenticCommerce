# Use the Adobe Commerce workflow

AgenticCommerce coordinates discovery, requirements, architecture, development, review, QA, and security for a scoped request. The friendly commands remember your project setup and generate the underlying request for you. The file-based interface below supports advanced requests and configured checks.

Start with integration discovery or a small review. A development run proposes a patch; applying it is a separate command.

## Friendly commands

For a presentation or rehearsal, start with `commerce demo`: it prepares a fresh fictional Git checkout, then offers guided discovery, a preview without model calls, or finish. Guided discovery continues in the same command and asks before starting real agents. Use `commerce demo --preview` to prepare and preview without questions or inference. See the [presenter walkthrough](demo.md).

From the AgenticCommerce checkout, add its executable to this terminal's PATH:

```bash
export PATH="$PWD/bin:$PATH"
commerce adobe discovery
```

You can start discovery directly. If the terminal has no configured project, it asks for the Commerce checkout, preferred AI platform (Codex by default), and files or folders to include, then resumes discovery. Choose a small module or sanitized project/integration notes. Setup expands chosen folders into an exact file list, shows exclusions and scope, and asks before saving. Source remains limited to 64 KiB including applicable `AGENTS.md`. `commerce setup` is also available separately to prepare or update a profile. No package, global command, or shell profile is installed; repeat the PATH export in a new terminal, or invoke `/path/to/AgenticCommerce/bin/commerce` directly.

Your setup lives in the Commerce checkout's Git metadata. It stores the platform and exact readable files, without credentials or application/test authorization. Newly added files are not included automatically; rerun setup or explicitly select a new scope with repeated `--file` options. A remembered file that becomes a directory is rejected until setup is updated. Applicable repository guidance is also shown before confirmation. File contents can change between runs; each run takes a fresh snapshot.

The demo runs against its generated checkout directly and prints follow-up commands with an explicit `--repo` path. Those commands work from any folder. Ordinary commands without `--repo` use the current checkout, not the most recently created demo. Creating a demo does not configure the AgenticCommerce source repository as your Commerce project.

After setup, run later commands from the Commerce checkout:

```bash
commerce adobe discovery --preview
commerce adobe discovery
commerce adobe review "Focus on order-export reliability"
commerce adobe fix "Orders are exported twice after a retry"
commerce adobe feature "Show a back-order availability label"
commerce adobe discovery --platform claude
commerce status
commerce report
```

`discovery` starts the planning route: discovery, requirements, design, backlog, and security assessment. In an interactive terminal it asks for the discovery focus, integrations of interest (optional), and known gaps or questions (optional). A description after `discovery` supplies the focus instead of prompting for it. For example:

```text
$ commerce adobe discovery
What should discovery focus on? [e.g. project and integrations]: Prepare for the ERP handover
Which integrations should we examine? (ERP, PIM, WMS; Enter if unknown): ERP order export and inventory import
Any known gaps or questions? (access, mappings, owners; Enter to skip): Who owns retries? Has sandbox access been approved?
...approved source, permissions, stage count, turn budget, and deadline...
Start these agents and use the selected platform? [y/N] y
...agent progress, loaded skills, and reported token usage...
```

This illustrates the conversation; run results depend on the supplied scope and selected service. Answers are included in the saved request as **USER-REPORTED DISCOVERY CONTEXT (unverified)**. They help agents investigate the supplied evidence; they do not verify implementation, access or runtime health, expand source scope, or grant permissions. Do not enter passwords, tokens, customer data, or credential values.

Discovery inventories integrations from supplied evidence without contacting ERP systems. After the questions it shows the source, permissions, stage count, turn budget, and deadline, then asks before starting agents. `--preview` validates and displays the selected workflow/scope without inference or saved run state. Preview, `--yes`, and `--json` skip the new questions and require an existing project profile; run `commerce setup` first. Platform prerequisites and validation limits are listed in step 1 below.

Fix/feature commands ask for the defect or desired change when a description is omitted, then ask which approved files may receive replacements. That selection applies only to the current proposal. Noninteractive use must supply the description and explicit `--write` targets. These shortcuts authorize no project commands/tests; use advanced request JSON to configure checks. Optional `--repo /path/to/checkout` lets you operate from another directory; `--platform` changes only the current run's platform.

The completed workflow presents its readable report automatically. Reports of at most 6,000 UTF-8 bytes and 100 lines appear in full in the terminal. Longer reports produce a short summary and a path to a private `report-<hash>.md` under the saved run's Git metadata. No source file is overwritten and no editor opens automatically. These local reports can contain supplied project information; treat them like the other saved run evidence.

`commerce report` presents artifacts, findings, integration gaps, and follow-ups from the latest friendly run with the same automatic output selection. Use `--output terminal` to print the full report regardless of length, or `--output file` to always create the Markdown report; `--output auto` restores the default. The same options work on `commerce adobe discovery|review|fix|feature`. They cannot be combined with `--json`.

```bash
commerce adobe discovery --output file
commerce report --output terminal
commerce report --output file
```

`commerce status` shows execution/application status and token coverage. Reports remain readable after checkout changes, with a historical-evidence label; stale evidence cannot authorize application. `--run <run-id>` selects an earlier saved run without entering a filesystem path. A new friendly run becomes the latest even if it fails; there is no fallback to an older candidate.

Before confirmation, the terminal shows the exact source, planned team, rough total estimate, permissions, and budgets in a concise summary. Add `--verbose` for per-step estimates, skills, available tools and expected artifacts. During execution, actual worker turns, tool calls, artifact saves, step outcomes and reported token usage remain visible. Available tools are permissions; only displayed tool-call events establish that a tool was invoked.

Each step and the total route include rough time ranges based on stage type and scoped source size. These are uncalibrated estimates, not guarantees or measured model speed. The friendly commands choose a total deadline from the upper estimate plus 30 seconds, bounded to 300–600 seconds. Each step has a separate 180-second default deadline, bounded by the remaining run time. For example, `commerce adobe discovery --repo "$commerce_repo" --timeout-seconds 600 --step-timeout-seconds 240` allows at most four minutes for a step and ten minutes overall. The preview warns when an estimate exceeds a selected deadline. Native session/response activity events, approved tool targets and actual step durations help distinguish the planned goal, observable activity and waiting for a result. Model reasoning and raw response text are not displayed.

In an interactive terminal, human output uses bordered sections and reveals lines with a short pause. A loading indicator shows elapsed waiting time during platform checks, worker turns and tool calls, and stops on completion, failure or cancellation. Add `--no-animate` to remove the pauses and spinner, for example `commerce demo --no-animate`. This does not simulate agent work or stream model tokens. Pipes and JSON remain plain and immediate, with usage/progress on stderr.

During execution, each step has a bordered `STEP 1/5 · RUNNING` heading. Worker turns, tool calls, tokens and the outcome stay beneath it; live activity updates one loading line. Use `--verbose` on discovery or demo for the full runtime log, or `--no-animate` for static activity.

Discovery continues through the work plan and security review when a worker returns valid artifacts identifying missing prerequisites. The terminal labels these as prerequisite gaps; the saved worker outcome remains `blocked`. The completed discovery reports quality `findings` and keeps gaps open for follow-up. This does not authorize implementation. Missing/invalid artifacts, execution failures and exceeded limits still stop a run; review/fix/feature blockers retain their stopping behavior.

After reviewing a feature/fix report and its saved patch:

```bash
commerce apply --check
commerce apply
```

Application shows the selected run, checkout, and changed files, then uses the existing saved-chain, review, check, snapshot, and journal guards. The write command asks for confirmation. It performs no commit, push, deployment, or tests. `--check` performs read-only readiness validation.

For automation, prepare a profile first, repeat `--file` for source selections and `--write` for replacement targets. `--yes` accepts the displayed scope without a prompt; it cannot infer fix/feature write targets. `--json` produces machine-readable stdout, with progress and scope notices on stderr. Neither mode asks discovery questions or starts setup inline. For example:

```bash
commerce setup --repo /path/to/commerce --file docs/agentic --file app/code/Acme/Erp --platform codex --yes
commerce adobe discovery --repo /path/to/commerce --preview --json
commerce adobe fix "Correct the scoped mapping" --repo /path/to/commerce --write app/code/Acme/Erp/Model/OrderExporter.php --yes
```

The remaining sections explain adapter setup and the advanced file-based interface. The named terminal commands do not install custom commands into Codex, Copilot, or Claude chat sessions.

## 1. Choose a platform

You need Node.js 22 or newer and Git. AgenticCommerce has no project dependencies to install. Planning and listing skills/tools work without an AI CLI or credentials. Executing agents requires the selected platform's prerequisites:

| Selector | Execution prerequisites | Current validation |
| --- | --- | --- |
| `codex` | Codex CLI **0.160.1**, authenticated through its saved CLI login | Authenticated execution exercised; default platform |
| `copilot` | Linux, Copilot CLI **1.0.105**, `COPILOT_GITHUB_TOKEN`; model `gpt-6.1-sol` | Native local-provider checks exercised; authenticated service execution unverified |
| `claude` | Linux outside WSL, Claude Code **2.1.286+ within 2.1.x**, local `ANTHROPIC_API_KEY`; model `claude-sonnet-4-6` | Experimental; native CLI and authenticated execution unverified |

These are this repository's adapter profiles, not recommendations to upgrade an existing CLI. Every execution requires a local capability probe; unsupported profiles fail rather than falling back to another platform. Claude's isolated profile uses a fixed key helper and does not import subscription login; managed deployments are unsupported. See the README's [Codex](../README.md#run-codex-roles), [Copilot](../README.md#run-copilot-roles), and [Claude](../README.md#run-claude-code-roles) setup details. Configure credentials locally, outside request JSON.

The same Commerce skills, tool permissions, integration register, and token reporting apply to all three platforms. Personal agent files and native client skills are not imported.

## 2. Try the supplied discovery example

From your AgenticCommerce checkout:

```bash
node bin/agentic-commerce.mjs skills --domain adobe-commerce --platform codex
node bin/agentic-commerce.mjs tools --domain adobe-commerce --platform codex
node bin/agentic-commerce.mjs plan examples/integration-discovery.json --repo . --domain adobe-commerce --platform codex
```

These commands make no model calls. Skills and tools execute through compatible workflow stages; the catalog commands only list metadata. The example uses fictional integration notes in this repository; it does not inspect a real Commerce installation. `plan` validates and describes the route, but does not inspect the scoped source contents or verify access/runtime readiness.

Once Codex is set up, execute that example with:

```bash
node bin/agentic-commerce.mjs run examples/integration-discovery.json --repo . --domain adobe-commerce --platform codex --timeout-seconds 300
```

This makes real model calls, produces discovery/planning artifacts, and leaves the fixture unchanged.

## 3. Prepare a real Commerce request

Use two distinct checkouts. Set these Bash variables to your paths and chosen platform:

```bash
workflow_home="/path/to/AgenticCommerce"
commerce_repo="/path/to/your/commerce-checkout"
workflow_platform="codex"
workflow_request="$HOME/agentic-commerce-requests/discovery.json"
workflow_output="$HOME/agentic-commerce-results"
mkdir -p "$HOME/agentic-commerce-requests" "$workflow_output"
cd "$workflow_home"
```

Keep requests and redirected command output outside the target checkout. Its snapshot covers the Git index, HEAD, and all Git-included/nonignored workspace files, including files outside the requested scope. Creating a result file there, editing another file, or committing during a run can invalidate its evidence. Existing dirty work can be part of the starting snapshot; it need not be reset.

Before planning, prepare small, sanitized project notes inside the Commerce checkout. For example:

| File | Useful content |
| --- | --- |
| `docs/agentic/project-context.md` | Installed edition/version, PHP runtime, actual storefront/framework, module names, verified local runtime commands, and known unknowns |
| `docs/agentic/integrations.md` | Systems and owners, directional flows, system of record, contract/mapping references, environments, logical access requirements, and dated verification reports |
| Explicit integration source files | The relevant exporter, consumer, mapping, or API contract needed to assess the requested flow |

List actual existing files. For execution, directory names and wildcards cannot replace file paths. Scoped source plus automatically included applicable `AGENTS.md` files must fit within **64 KiB**. Files must be regular UTF-8 text included in the Git snapshot; ordinary nonignored untracked files are allowed. Narrow large modules to the relevant files and record any missing context as a gap.

Review those contents before submitting them to the chosen model. Use logical credential references, sanitized logs, and synthetic examples. Excluded paths include `.env`, `auth.json`, `app/etc/env.php`, and private keys; path exclusions cannot find secrets embedded in ordinary source. Documents supply evidence and context; the request's workflow and authorization fields determine permitted actions.

### Discovery request

Save the following JSON at the path in `$workflow_request`. Replace the sample module and documentation paths with files that exist in your Commerce checkout, and adjust the request to the flows you want examined:

```json
{
  "version": 1,
  "domain": "adobe-commerce",
  "platform": "codex",
  "workflow": "planning",
  "request": "Discover the ERP order-export and inventory-import flows evidenced in the supplied files. Record owners, contracts, mappings, acceptance criteria, and missing information. Keep implementation completeness, environment access, and reported runtime health separate. Preserve supplied verification dates and identify untested scenarios and next actions. Missing source means not observed in scope. Produce a discovery backlog and questions; do not retrieve credentials, contact systems, change application files, or claim current connectivity was tested.",
  "scope": {
    "paths": [
      "docs/agentic/project-context.md",
      "docs/agentic/integrations.md",
      "app/code/Acme/Erp/Model/OrderExporter.php"
    ],
    "environment": "local"
  },
  "authorization": {
    "applicationChanges": false,
    "testExecution": false
  },
  "security": {
    "assessment": "required",
    "reason": "ERP integration design crosses an external trust boundary; review only the supplied sanitized evidence.",
    "areas": ["external-trust"]
  },
  "budget": {
    "maxTaskDispatches": 12,
    "maxToolCallsPerTask": 1,
    "maxReworkRounds": 0
  }
}
```

The `planning` route starts with project/integration discovery, then requirements, technical design, and a work plan/estimate. This request also activates a security review. It authorizes neither application changes nor project commands. The register can describe supplied reports of remote environments; execution itself remains local and does not contact them.

## 4. Preview, then run

```bash
node bin/agentic-commerce.mjs plan "$workflow_request" --repo "$commerce_repo" --domain adobe-commerce --platform "$workflow_platform" > "$workflow_output/discovery-plan.json"
```

Review the planned paths, roles, permissions, skills, and tool declarations. Always select `adobe-commerce` in JSON or on the CLI: the domain default is `generic`. CLI selectors override JSON. Optional `plan --save` stores a plan only; it does not execute it.

When the scope is right:

```bash
node bin/agentic-commerce.mjs run "$workflow_request" --repo "$commerce_repo" --domain adobe-commerce --platform "$workflow_platform" --timeout-seconds 300 > "$workflow_output/discovery-result.json"
```

`run` takes the request JSON and creates a fresh saved run automatically. It does not execute `discovery-plan.json` or resume a saved plan. Model calls consume the selected platform's usage allowance/billing.

Progress and reported token consumption stay visible on **stderr**, while stdout contains the JSON result. Input tokens include prompts, skills, source, and history; separate per-skill usage and billing costs are unavailable. Missing usage is labelled unavailable or partial. A tool continuation consumes another model turn and task dispatch.

The advanced `run` command's default total deadline is 180 seconds; this example selects 300. The maximum total is 600 seconds. Each step defaults to 180 seconds across all its model/tool turns; use `--step-timeout-seconds` to change that limit up to 600 seconds. The effective step deadline is always bounded by the remaining total run time. An estimate is informational and does not stop a step by itself. Ctrl+C cancels execution. Dispatch budgets bound turns, not tokens or money. Keep room for tool continuations and an extra security stage when security is `required` or `unknown`. `maxReworkRounds: 0` disables rework; explicitly choosing `1` or `2` permits bounded candidate revision after actionable independent findings or executed check failures. All attempts share the run deadline, model-dispatch budget, and per-stage broker-call limits. Friendly fix/feature commands expose `--rework-rounds 1`; they still authorize no project commands. See [acceptance coverage and bounded rework](../README.md#acceptance-coverage-and-bounded-rework) for exact evidence and stopping rules.

Startup capability probes keep their own short timeouts. They can exceed an unusually short selected run budget before the executor checks the elapsed time and prevents worker dispatch.

## 5. Read the saved evidence

Copy the **saved-run root** printed to stderr after `Saved:`:

```bash
saved_run="/absolute/path/printed/after/Saved"
node bin/agentic-commerce.mjs inspect "$saved_run"
```

The root is normally `<git-directory>/agentic-commerce/<run-id>`. The stdout result's `directory` field points to its `execution` subdirectory; pass the root, not that subdirectory, to `inspect` and `apply`.

| Location beneath `$saved_run` | What to read |
| --- | --- |
| `run.json` | Original request, selectors, planned roles, and snapshot |
| `execution/profile.result.json` | Project profile and the full `integration-register` artifact; its `content` is JSON encoded as a string |
| `execution/<stage>.result.json` | Stage artifacts, findings, questions, limitations, and reported usage |
| `execution/state.json` | Execution status, budgets, aggregate usage, artifact references, and integration summary |
| `execution/<stage>.checks.json` | Saved configured-check evidence; empty when no checks ran |
| `execution/candidate.patch` | Proposed changes, for feature/fix runs only |

`inspect` and the run summary expose separate integration implementation/access/runtime counts, follow-ups, owners, and open questions. Review the full register for individual flows. Unknown access stays unverified; a historic supplied report does not establish current health. Integration discovery does not perform live ERP connectivity, synchronization, or sandbox verification.

`executionStatus: completed` means the workflow completed. `qualityOutcome: limited` means bounded analysis; `findings` means issues remain in the recorded results. Neither means the application is ready to release. A blocker stops downstream dispatch. CLI exit code `2` means blocked; errors return `1`. On failure, use the saved path to inspect available records; artifacts exist only for stages that reached them.

## 6. Request a review or a code change

Choose the route in request JSON:

| `workflow` | Use it for | Executable with `run`? |
| --- | --- | --- |
| `planning` | Discovery, requirements, design, and backlog | Yes |
| `review` | Findings on supplied files | Yes |
| `feature` | Existing-file change with requirements/design, implementation, review, QA, and summary | Yes |
| `fix` | Reproduction/investigation, existing-file fix, review, and QA | Yes |
| `investigate`, `audit`, `clarify` | Proposed investigation/audit/clarification routes | Planning only |

A `review` request uses `applicationChanges: false` and `testExecution: false`. Start from the [review example](../examples/review.json), select `adobe-commerce`, replace its paths/request, and budget for its two stages plus any security review and tool continuations.

For an existing source-file change, save a separate request such as `$HOME/agentic-commerce-requests/availability-feature.json`. Adapt this example to the actual code and desired behavior:

```json
{
  "version": 1,
  "domain": "adobe-commerce",
  "platform": "codex",
  "workflow": "feature",
  "request": "Update the existing availability label so backordered items display 'Available on back order', available items display 'In stock', and unavailable items display 'Out of stock'. Define the precedence when flags overlap. Inspect supplied runtime and template contracts, preserve existing public interfaces and unrelated behavior, and propose replacements only for the scoped ViewModel. Flag missing dependencies or rendering/cache assumptions. No commands or tests are authorized; distinguish static QA from runtime verification.",
  "scope": {
    "paths": [
      "docs/agentic/project-context.md",
      "app/code/Acme/Stock/ViewModel/Availability.php",
      "app/code/Acme/Stock/view/frontend/templates/availability.phtml"
    ],
    "writePaths": ["app/code/Acme/Stock/ViewModel/Availability.php"],
    "environment": "local"
  },
  "authorization": {
    "applicationChanges": true,
    "testExecution": false
  },
  "security": {
    "assessment": "unknown",
    "reason": "Assess the supplied storefront rendering and data-scope context before concluding that security review is unnecessary.",
    "areas": []
  },
  "budget": {
    "maxTaskDispatches": 20,
    "maxToolCallsPerTask": 1,
    "maxReworkRounds": 0
  }
}
```

Here `scope.paths` provides readable context, while `scope.writePaths` allows replacements only for the ViewModel. Without `writePaths`, the explicit source scope also defines replacement scope, subject to protected-path checks. `applicationChanges: true` allows a patch proposal; `run` still leaves the checkout unchanged. Only existing-file replacements are supported, so creating a new Magento module or new files is outside this implementation.

Preview and execute the feature request with its own request path and output filenames:

```bash
workflow_request="$HOME/agentic-commerce-requests/availability-feature.json"
node bin/agentic-commerce.mjs plan "$workflow_request" --repo "$commerce_repo" --domain adobe-commerce --platform "$workflow_platform" > "$workflow_output/availability-plan.json"
node bin/agentic-commerce.mjs run "$workflow_request" --repo "$commerce_repo" --domain adobe-commerce --platform "$workflow_platform" --timeout-seconds 300 > "$workflow_output/availability-result.json"
```

Supply observable acceptance criteria and accurate security areas for your real change; risk is declared, not automatically inferred.

### Optional skills

Commerce automatically selects project discovery, integration discovery, development, and activated security skills for their compatible stages. Optional style or performance guidance can be added to a compatible request:

```bash
node bin/agentic-commerce.mjs plan "$HOME/agentic-commerce-requests/availability-feature.json" --repo "$commerce_repo" --domain adobe-commerce --platform "$workflow_platform" --skill magento-module-style --skill commerce-performance-triage
```

Pass the same flags to `run`, or save `"skills": ["magento-module-style", "commerce-performance-triage"]` in the request. CLI skill selections replace the saved selection. Skills add procedures; they do not grant commands or extra permissions. A style skill alone does not execute PHPCS. A style skill on a discovery-only request is rejected because it has no implementation stage.

### Optional configured checks

Feature/fix QA can run up to three exact trusted commands when `testExecution` is true and the request supplies `checks`. Both are needed. See the complete [self-contained configured-check example](../examples/feature-checks.json).

For a matching host PHP runtime you have already verified, a narrowly scoped syntax check can be configured by merging these fields into a feature/fix request:

```json
{
  "authorization": {
    "applicationChanges": true,
    "testExecution": true
  },
  "checks": [
    {
      "id": "availability-php-syntax",
      "command": ["php", "-l", "app/code/Acme/Stock/ViewModel/Availability.php"],
      "timeoutSeconds": 15
    }
  ]
}
```

Update the request text too: name the authorized check and remove the earlier prohibition on commands. Syntax checks do not verify business behavior. Each configured command runs once before candidate QA, against the candidate in a temporary copy of scoped files; QA reuses that saved evidence. Failures block application.

That copy has no imported `vendor`, Composer dependencies, credentials, Warden configuration, or full Commerce runtime. Do not paste an existing Warden/PHPCS/PHPUnit command into `checks` and assume it can use your live checkout. Commands run with a minimal environment and separate HOME/TMPDIR; they are trusted code execution, not an OS/network sandbox. Use only checks whose inputs/runtime are available there. Run project-specific Commerce/Warden validation separately in its verified environment; report those results with their actual candidate/revision and environment rather than claiming the agent executed them.

## 7. Review and apply a candidate

After a completed feature/fix run, use that run's saved root:

```bash
saved_run="/absolute/path/printed/after/the/feature-run/Saved"
less "$saved_run/execution/candidate.patch"
node bin/agentic-commerce.mjs apply "$saved_run" --check
```

Read the independent review, validation, activated security, findings, and configured-check evidence alongside the patch. `--check` validates application readiness without changing source. When you choose to update the original local checkout:

```bash
node bin/agentic-commerce.mjs apply "$saved_run"
node bin/agentic-commerce.mjs inspect "$saved_run"
git -C "$commerce_repo" diff
```

Application requires a matching saved chain/snapshot, clear candidate-stage results, and successful configured checks when present. Dependency manifests, schemas/migrations, deployment configuration, and Commerce `app/etc` paths are protected. Application creates no commit, push, deployment, or release. It does not establish acceptance coverage beyond recorded evidence. See [application guards and interruption handling](../README.md#apply-a-reviewed-candidate).

## Common problems

| Symptom | Next step |
| --- | --- |
| `Project is not set up` after creating a demo | Use the printed command containing `--repo` and the demo checkout. Without it, the command targets your current checkout. `commerce demo` can also start guided discovery directly. |
| `Execution scope must list individual files` | Replace directories with the relevant existing file paths. |
| Missing/excluded context or more than 64 KiB | Check paths relative to the Commerce root, Git inclusion, applicable `AGENTS.md` size, and supplied file sizes; narrow the scope. |
| Dispatch budget exhausted | Count planned stages, security, and tool continuations; narrow the task or adjust the explicit budget, then start a fresh run. |
| Unsupported CLI/model or failed capability probe | Check the adapter profile in step 1. Planning still works; no alternate platform is selected automatically. |
| Missing Copilot/Claude credential | Configure the named variable locally using the README setup; do not put secrets in the request. |
| Snapshot changed | Preserve current work, finish any edits, and generate a fresh run. Avoid redirected output inside the target checkout. |
| Blocked or interrupted run | Read its available records, resolve the cause, and start a new request/run. Saved workers cannot resume. |
| Interrupted `apply` / `recovery-required` | Reconcile the private application journal and lock as described in the README; do not delete an active lock or edit saved evidence to force a pass. |

Saved runs contain source, prompts, and private project details. Keep them local. For the exact contracts and remaining delivery work, see [architecture](architecture.md).
