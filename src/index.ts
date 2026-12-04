#!/usr/bin/env node
// FR-3.2, FR-3.4

function main(): void {
  const key = process.env.PLANMERE_MCP_KEY?.trim();
  if (!key) {
    process.stderr.write('PLANMERE_MCP_KEY is not set\n');
    process.exitCode = 1;
  }
}

main();
