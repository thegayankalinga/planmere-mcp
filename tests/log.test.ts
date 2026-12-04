// FR-3.4
import { describe, expect, it, vi } from 'vitest';
import { createLogger, formatRedactedError, redact } from '../src/log.js';

const SAMPLE_KEY = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd000000';
const SECOND_KEY = 'pmk_abcdef0123456789ABCDEF0123456789abcdef01AAAAAA';
const CF_SECRET = 'cf-secret+with[regex](chars)$123';

describe('log and redaction', () => {
  it('FR_3_4_redacts_mcp_keys_and_cf_secret_from_messages', () => {
    const raw = `Auth failed for ${SAMPLE_KEY} with CF ${CF_SECRET} and ${SECOND_KEY}`;
    const cleaned = redact(raw, [CF_SECRET]);

    expect(cleaned).not.toContain(SAMPLE_KEY);
    expect(cleaned).not.toContain(SECOND_KEY);
    expect(cleaned).not.toContain(CF_SECRET);
    expect(cleaned).toContain('[REDACTED]');
  });

  it('FR_3_4_redacts_mcp_keys_and_cf_secret_from_error_stacks', () => {
    const err = new Error(`Failed calling server with ${SAMPLE_KEY} and ${CF_SECRET}`);
    err.stack = `Error: Failed calling server with ${SAMPLE_KEY}\n    at fetch (${CF_SECRET}:1:1)`;

    const formatted = formatRedactedError(err, [CF_SECRET]);

    expect(formatted).not.toContain(SAMPLE_KEY);
    expect(formatted).not.toContain(CF_SECRET);
    expect(formatted).toContain('[REDACTED]');
  });

  it('FR_3_4_logger_writes_only_to_stderr_and_never_stdout', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    try {
      const logger = createLogger({ secrets: [CF_SECRET] });
      logger.info(`Connecting with ${SAMPLE_KEY}`);
      logger.warn(`Header secret ${CF_SECRET}`);
      logger.error('Request failed', new Error(`Boom ${SAMPLE_KEY} ${CF_SECRET}`));

      expect(stdoutSpy).not.toHaveBeenCalled();
      expect(stderrSpy).toHaveBeenCalledTimes(3);

      const written = stderrSpy.mock.calls.map((call) => String(call[0])).join('');
      expect(written).not.toContain(SAMPLE_KEY);
      expect(written).not.toContain(CF_SECRET);
      expect(written).toContain('[REDACTED]');
    } finally {
      stderrSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });
});
