#!/usr/bin/env node
import { runCommerce } from '../src/friendly-cli.mjs';

try {
  const result = await runCommerce(process.argv.slice(2));
  process.exitCode = result?.exitCode ?? 0;
} catch (error) {
  process.stderr.write(`Commerce: ${String(error.message).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')}\n`);
  process.exitCode = 1;
}
