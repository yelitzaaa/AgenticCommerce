# AgenticCommerce pilot

The pilot coordinates scoped discovery, planning, independent review, and existing-file feature/fix proposals. It can run explicitly configured checks, track acceptance coverage, and perform up to two authorized revision rounds. Applying a proposal remains a separate local command.

Real Adobe Commerce/Warden execution, live ERP checks, file creation, parallel workers, automatic resumption, and verified application delivery are outside this pilot. A reviewed proposal or passing synthetic check does not establish Commerce compatibility.

## Start with a preview

Use Linux with Node.js 22 and Git as the pilot reference environment. The repository requires Node.js 22 or newer, but CI targets Node 22 on Linux. Native worker execution on macOS and Windows has not been validated for this pilot.

From the AgenticCommerce checkout:

```bash
node --version
git --version
export PATH="$PWD/bin:$PATH"
commerce demo --preview
```

There are no project dependencies or global packages to install. This creates a fresh fictional Git checkout and previews its normal workflow. It needs no AI CLI, authentication, or model calls. Keep the printed **Demo checkout** path; follow-up commands include the exact `--repo` selection, so you can stay in your current shell folder.

Preview success confirms preparation and planning only. It creates no agent results or saved execution report. To inspect machine-readable preparation output, use `commerce demo --preview --json`; notices remain on stderr.

For a guided walkthrough, run `commerce demo` in an interactive terminal. Choose preview to rehearse without inference, or guided discovery to answer questions and review the scope before authorizing real agents. See the [presenter walkthrough](demo.md) for the complete script and a genuine saved-report fallback.

## Choose a worker platform

| Platform | Pilot position | Execution prerequisites and evidence |
| --- | --- | --- |
| Codex | Default for the first live pilot | CLI 0.160.1 with existing local authentication. Prior authenticated execution was exercised; each run still requires its capability probe. The new rework loop has fixture evidence, not a recorded live-service demonstration. |
| Copilot | Experimental | Linux, CLI 1.0.105, and an explicit local `COPILOT_GITHUB_TOKEN`. Native loopback checks were exercised; authenticated service execution remains unverified. |
| Claude Code | Experimental | Linux outside WSL, CLI 2.1.286 or newer within 2.1.x, and an explicit local `ANTHROPIC_API_KEY`. Native and authenticated compatibility remain unverified; process fixtures do not establish them. |

These are repository capability profiles, not the latest client versions or an instruction to downgrade an existing installation. Unsupported versions and managed configurations fail closed. No adapter falls back to another platform. See [platform setup](adobe-commerce-workflow.md#1-choose-a-platform) before authorizing execution. Keep credentials in your local client/shell, never in prompts, request files, or feedback.

## Use your own scoped evidence

Choose sanitized project notes or a few relevant existing source files first. From the AgenticCommerce checkout, with the temporary PATH above still active:

```bash
commerce_repo="/path/to/your/commerce-checkout"
commerce setup --repo "$commerce_repo"
commerce adobe discovery --repo "$commerce_repo" --preview
commerce adobe discovery --repo "$commerce_repo"
commerce status --repo "$commerce_repo"
commerce report --repo "$commerce_repo" --output terminal
```

Replace the example path with your checkout. Setup asks for the platform and exact readable files; it grants no replacement or test permission. The ordinary discovery command asks about your focus and gaps, then displays source, repository instructions, permissions, workers, budgets, and deadlines before confirmation. Confirming execution uses the selected platform's service and allowance. Discovery answers remain unverified user-reported context.

Reports separate supplied implementation evidence, access gaps, and historical runtime reports. Discovery does not contact integrations or verify credentials. Short reports print in the terminal; longer reports become private Markdown under the saved run. Raw run records can contain supplied source and prompts; keep them local and share only sanitized excerpts.

## Review a change proposal

In a disposable checkout, you can try:

```bash
commerce adobe fix "Describe the bounded defect" --repo "$commerce_repo" --rework-rounds 1
commerce report --repo "$commerce_repo"
commerce apply --repo "$commerce_repo" --check
```

The fix command asks which approved existing files may receive replacements and confirms the scope before workers start. Rework defaults to zero; `--rework-rounds 1` permits one additional candidate round after actionable independent findings. All rounds share dispatch, per-stage tool, and run-deadline budgets. Blockers and unavailable checks stop execution. Readiness checks validate the saved chain without changing source or rerunning project commands.

Friendly shortcuts run no project tests: their QA is static analysis. Advanced requests can configure exact commands and acceptance criteria; [feature-rework.json](../examples/feature-rework.json) is a standalone JavaScript example. Those commands run on temporary scoped copies without Commerce dependencies or services. Only a separate explicit `commerce apply --repo "$commerce_repo"` may write a validated candidate. Review the patch first; readiness may be blocked, and application is not runtime acceptance.

## Resolve common stops

| Symptom | Next step |
| --- | --- |
| `commerce` is not found | Export PATH from the AgenticCommerce checkout again. The setting lasts only for that terminal. |
| Project is not set up | Run `commerce setup --repo` with your intended checkout. Demo commands must use the printed demo path rather than the AgenticCommerce source checkout. |
| Client version or capability probe is rejected | Compare the actual client with its documented profile. Keep the gate intact; preview remains available without a client. |
| Discovery reports missing prerequisites | Review its questions and owners. Completed analysis can still contain gaps; it does not imply implementation readiness. |
| A run exceeds a budget or is cancelled | Inspect the saved status and known usage, then start a fresh scoped run if appropriate. Interrupted runs cannot resume automatically. |
| Application readiness is blocked | Review findings, configured-check/coverage gaps, and snapshot currency. Changed contracts or source require a fresh run; do not reuse older candidate evidence. |

## Pilot feedback and release checks

Record the repository revision, OS, Node/client versions, command/workflow, sanitized scope, run ID, expected behavior, and observed outcome. Distinguish preview, model execution, project checks, and application. Include whether QA was static or had recorded checks, the candidate attempt, unresolved findings, elapsed time, and reported token coverage. Do not attach raw credentials, customer data, or private run directories.

The repository uses the [MIT License](../LICENSE). Before distributing the pilot, rehearse the no-model preview and inspect the actual CI result for the published revision. The [CI workflow](../.github/workflows/ci.yml) runs the Node regression suite on pushes and pull requests on Linux/Node 22. It installs no AI clients or project dependencies and supplies no model credentials. Native-client cases skip when their required executable/profile is unavailable. CI results do not certify authenticated providers or Commerce runtime compatibility; a configured workflow is not a completed hosted run.

For a focused local onboarding check:

```bash
node --test test/demo-command.test.mjs test/demo-project.test.mjs test/friendly-cli.test.mjs
```

To reproduce the complete CI test command manually when you choose to run the full suite:

```bash
node --test test/*.test.mjs
```
