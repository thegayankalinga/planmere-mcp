#!/usr/bin/env node
// FR-3.2, FR-3.4
import { createLogger } from './log.js';
import { SettingsError, readSettings } from './settings.js';

function main(): void {
  const rawSecrets = [
    process.env.PLANMERE_MCP_KEY?.trim() ?? '',
    process.env.PLANMERE_CF_ACCESS_CLIENT_SECRET?.trim() ?? ''
  ];
  const logger = createLogger({ secrets: rawSecrets });

  try {
    readSettings(process.env);
  } catch (err) {
    if (err instanceof SettingsError) {
      process.stderr.write(`${logger.redact(err.message)}\n`);
    } else {
      logger.error('Failed to start Planmere MCP server', err);
    }
    process.exitCode = 1;
  }
}

main();
