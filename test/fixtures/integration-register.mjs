export function emptyIntegrationContent(input) {
  return JSON.stringify({ version: 1,
    coverage: { paths: input.context.files.map(({ path }) => path), limitations: ['Synthetic supplied-file scope only; no live checks.'] },
    integrations: [], unknowns: ['No integrations were observed in this synthetic scope; project-wide presence is unknown.'] });
}
