import { verifyCapabilities } from './capabilities.mjs';
import { runCodex } from './codex.mjs';
import { runCopilot, verifyCopilotCapabilities } from './copilot.mjs';
import { runClaude, verifyClaudeCapabilities } from './claude.mjs';
import { requireValue } from './contracts.mjs';

export function executionAdapter(platform) {
  requireValue(['codex', 'copilot', 'claude'].includes(platform), 'Unsupported execution platform.');
  if (platform === 'claude') return { worker: runClaude, preflight: verifyClaudeCapabilities };
  return platform === 'copilot'
    ? { worker: runCopilot, preflight: verifyCopilotCapabilities }
    : { worker: runCodex, preflight: verifyCapabilities };
}
