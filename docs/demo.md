# Demo AgenticCommerce

Use this walkthrough for a five-minute mixed technical/business presentation. The command creates fictional data in a separate temporary Git checkout. It requires Node.js 22 and Git, with no project dependencies to install.

## The story

> A Commerce project can have ERP code while ownership, mappings, access, and verification are still incomplete. Type one command, answer a few business questions, and approve the source scope. AgenticCommerce coordinates specialists to turn that uncertainty into an evidence-backed work plan, with progress and reported token consumption in the terminal.

The five minutes describe the presentation structure, not a promised model runtime. Rehearse a real run beforehand and retain its saved report. During the presentation, demonstrate the interactive questions live; if execution takes longer than the slot, switch to that explicitly labelled rehearsal report.

## Prepare the demo

From your AgenticCommerce checkout:

```bash
export PATH="$PWD/bin:$PATH"
commerce demo
```

This creates a **new** temporary Git project containing fictional project/ERP notes, a small JavaScript stock-label function, repository guidance, and remembered read scope. It stages only the generated files as a comparison baseline; it makes no commit or remote. Existing application checkouts and personal AI settings are untouched.

In an interactive terminal, it offers three choices:

1. Guided discovery (the default): answer discovery questions, then review and confirm before real agents start.
2. Preview: inspect the workflow without model calls.
3. Finish: keep the prepared project for later.

The menu uses the generated checkout directly. You stay in your current shell folder; there is no `cd` step. Preparation itself does not run agents, create discovery results, or report invented token counts. To create a fresh project and preview immediately, without questions:

```bash
commerce demo --preview
```

No AI CLI, credentials, or network access is needed for preparation/preview. Noninteractive or `--json` demo invocation only prepares the checkout unless preview is requested. `commerce demo --platform copilot` or `--platform claude` changes the demo's remembered platform; it does not establish adapter/service compatibility. Use Codex for the first live demonstration if its supported CLI/login is already set up; see [platform prerequisites](adobe-commerce-workflow.md#1-choose-a-platform).

## Run the interactive conversation

Choose guided discovery from the `commerce demo` menu. The demo already remembers its fictional checkout and read scope, and continues straight into the questions. For your own project, `commerce adobe discovery` starts setup inline when needed: choose the checkout, platform, and source scope, approve saving that setup, then continue into discovery. You do not need to prepare a request JSON file or run a separate setup command.

Use answers like these in the presentation:

```text
$ commerce demo
...fictional project prepared; choose guided discovery from the menu...
What should discovery focus on? [e.g. project and integrations]: Prepare the Commerce project for an ERP handover
Which integrations should we examine? (ERP, PIM, WMS; Enter if unknown): ERP order export and inventory import
Any known gaps or questions? (access, mappings, owners; Enter to skip): Who owns retries? What is missing for sandbox access?
...approved source and repository guidance...
...permissions, specialist route, turn budget, and deadline...
Start these agents and use the selected platform? [y/N] y
...actual specialist progress, loaded skills, and reported token usage...
...actual report, or a summary and Markdown report path...
```

This is an illustrative conversation, not a fabricated agent result. The focus can also be supplied after `discovery`; integrations and questions are optional. Answers become **USER-REPORTED DISCOVERY CONTEXT (unverified)** in the saved request. They guide investigation of the approved evidence; they do not prove access or runtime health, grant permissions, or add files to the scope. Never enter passwords, keys, or customer data.

Pause at the confirmation to explain what the command will read and what it may do. Confirming uses the configured platform's real service and usage allowance. Agent output, token reports and elapsed time depend on the service. Discovery may finish with findings or a blocker; present that actual outcome. `--preview`, `--yes`, and `--json` skip the discovery questions and inline setup; use the ordinary interactive demo for the presentation.

Before confirmation, a concise summary shows the exact source, planned team, rough total estimate, permissions, and budgets. Add `--verbose` to demo or discovery for per-step estimates, skills, available tools, and expected artifacts. During the run, actual worker turns, tool calls, saved artifacts and step outcomes appear with reported token usage. Listed tools are available capabilities; a tool is called only when an actual call is shown.

Each step has a rough time range calculated from its type and scoped source size. The ranges are labelled uncalibrated; they do not promise a finish time or stop a step. The friendly run deadline follows the total upper estimate plus 30 seconds within 300–600 seconds. The separate per-step deadline defaults to 180 seconds within the remaining run budget. You can select different limits with `commerce demo --timeout-seconds 600 --step-timeout-seconds 240`. A timing notice identifies budgets below an estimated upper range. Live session/response status events, approved tool targets, elapsed loading time and actual step durations show observable progress without exposing model reasoning or raw response text.

During execution, each step has a bordered `STEP 1/5 · RUNNING` heading. Worker turns, tool calls, tokens and the outcome stay beneath it; live activity updates one loading line. Use `--verbose` on discovery or demo for the full runtime log, or `--no-animate` for static activity.

Bordered terminal sections reveal their lines with a short pause so the audience can follow. A loading indicator shows elapsed waiting time during platform checks, worker turns, and tool calls. It stops on completion, failure or cancellation. Use `commerce demo --no-animate` to show lines immediately without the spinner. Pipes and JSON output remain plain and immediate. The display does not fabricate agent progress or stream model tokens.

Short reports appear in the terminal. Reports over 6,000 UTF-8 bytes or 100 lines are saved as private Markdown under the saved run's Git metadata, and the terminal shows a short summary and file path. No editor opens automatically. The demo prints follow-up commands containing its exact `--repo` path, ready to run from your current folder. To adapt the examples below, set `demo_repo` to the printed **Demo checkout** path:

```bash
demo_repo="/tmp/agentic-commerce-demo-REPLACE_WITH_YOUR_PATH"
commerce status --repo "$demo_repo"
commerce report --repo "$demo_repo" --output terminal
commerce report --repo "$demo_repo" --output file
```

`--output terminal` always prints the full report; `--output file` always saves it. The default is `--output auto`, which also works on the discovery command. Human output selection cannot be combined with `--json`.

To preview or restart discovery on that same project, use `commerce adobe discovery --repo "$demo_repo" --preview` or omit `--preview` for the guided questions. Running `commerce adobe discovery --preview` without `--repo` uses your current checkout. It does not find the last demo automatically; from the AgenticCommerce source checkout, that can produce “Project is not set up.”

Before the presentation, retain the demo checkout and record the run ID printed by `commerce status --repo "$demo_repo"`. Leave its source/index unchanged so the report remains current. A temporary directory can be removed by the operating system, so preserve your rehearsal checkout for the presentation session. Export the PATH again in a new terminal. Requests, prompts, source and execution records are local; this command does not publish a repository or hosted demo.

## Five-minute presenter script

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | README and the problem | “Teams need to know what is implemented, what access is missing, and what has actually been verified.” |
| 0:30 | `commerce demo`, choose guided discovery | “This creates a fresh fictional project with a known, bounded scope and continues right here. No agents have run yet.” |
| 1:00 | Answer the discovery questions, pause before confirmation | “We describe the business goal and known unknowns in the terminal. The command selects the specialists and shows scope and permissions.” |
| 1:30 | Confirm real discovery, or show an explicitly labelled rehearsal run | “Each specialist receives scoped source, relevant skills and exact prerequisite artifacts. Model turns run sequentially; progress shows loaded skills and reported token usage.” |
| 3:30 | The terminal report or printed Markdown path; printed status command if needed | “The result separates implementation, access and reported runtime evidence, with owners, gaps and next actions. Long reports become a local file.” |
| 4:30 | Explain the code-change route | “A feature or fix produces a proposal. Independent review and QA precede separate guarded application.” |

If a real run takes longer than the slot, explain the progress and switch to a genuine saved rehearsal report. Preview itself cannot produce that report.

## What the discovery should reveal

The fictional input contains these deliberately incomplete facts. Judge the actual output against them rather than treating this list as a generated result:

- **Order export:** partial implementation is reported in notes; no ERP exporter source is supplied to verify it directly. Acknowledgment, retry and reconciliation gaps remain.
- **Inventory import:** implementation is not observed in the supplied scope. Its absence from those files does not establish absence from an entire project.
- **Sandbox access:** a provisioning request is pending; the logical credential reference does not prove access works.
- **Runtime health:** a historical sandbox report retains its date and limitations. It does not prove current connectivity or retry behavior.
- **Follow-ups:** owners, missing contract/mapping details, unassigned implementation ownership and proposed acceptance criteria stay explicit.

Point to these distinctions in the actual report. The demo supplies no live ERP endpoint, credential values, Magento installation, PHP/Warden runtime, or full application test environment.

## Optional: show a change proposal

Keep this outside the five-minute critical path. The feature route has nine specialist stages with its default security assessment. Using the same `demo_repo` path, start without writing a request file:

```bash
commerce adobe feature --repo "$demo_repo"
```

When asked for the change, enter: “The stock-status label must show 'Available on back order' for 'backorder', 'In stock' only for true, and 'Out of stock' for false and every unknown value. Preserve the exported function name.” Select only the displayed JavaScript stock-label file as a replacement target. Pause at confirmation to show that permission is limited to a proposal for that file; then choose whether to use real agents. The original source remains unchanged during the run. After it completes:

```bash
commerce report --repo "$demo_repo"
commerce apply --repo "$demo_repo" --check
```

Review the saved patch/evidence before choosing to apply. Findings or other guards can block application; do not promise a pass. These shortcuts run no project checks: QA is static analysis, and `apply --check` validates application readiness rather than business correctness. This fixture does not establish Adobe Commerce runtime compatibility.

If the candidate is ready and you choose to apply it inside this generated checkout:

```bash
commerce apply --repo "$demo_repo"
git -C "$demo_repo" diff -- src/stock-status.mjs
```

The index remains the generated baseline; no commit, push or deployment occurs. This step demonstrates local application only.

## A reliable fallback

If the live run fails or blocks, show `commerce status --repo "$demo_repo"` and describe its actual stop reason. A failed new run becomes the latest; it does not automatically select an older success.

To show a genuine successful rehearsal explicitly, substitute the checkout and run ID you recorded:

```bash
commerce report --repo /path/to/your/rehearsal-checkout --run YOUR_SAVED_RUN_ID
```

Say: “This is the recorded rehearsal result, not the current failed attempt.” If the source has changed, the report labels the evidence historical. If there is no saved successful run, show the preview and fictional inputs; do not describe them as executed discovery.

Run `commerce demo` again to start with a fresh project. It retains earlier demo directories and records rather than overwriting them.

## Claims to make accurately

| Demonstrated | Limit |
| --- | --- |
| Named commands and built-in Commerce skills | Native client skills/chat commands are not installed |
| Multiple platform adapters | Codex has prior authenticated execution evidence; Copilot authenticated service execution and Claude native/authenticated compatibility remain unverified |
| Integration discovery | Supplied evidence inventory, without live ERP verification |
| Reported input/output tokens | No billing prices, spend guarantee, or separate per-skill usage |
| Scoped proposals, revision-bound acceptance evidence, opt-in rework and application guards | Rework is disabled by default and limited to two additional rounds; automatic resume and Commerce runtime verification remain unsupported |

For implementation questions, open [architecture](architecture.md). For ordinary project setup, use the [usage guide](adobe-commerce-workflow.md).

For pilot onboarding, platform support and evidence boundaries, use the [pilot guide](pilot.md).
