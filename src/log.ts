// FR-3.4, MC-AC20

const MCP_KEY_PATTERN = /pmk_[A-Za-z0-9]+/g;
const REDACTED = '[REDACTED]';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LoggerOptions {
  readonly secrets?: readonly string[];
  readonly write?: (chunk: string) => void;
}

export interface Logger {
  redact(text: string): string;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export function redact(text: string, secrets: readonly string[] = []): string {
  let result = text.replace(MCP_KEY_PATTERN, REDACTED);

  const uniqueSecrets = [...new Set(secrets.filter((s) => s.length > 0))].sort(
    (a, b) => b.length - a.length
  );

  for (const secret of uniqueSecrets) {
    result = result.replaceAll(secret, REDACTED);
  }

  return result;
}

export function formatRedactedError(err: unknown, secrets: readonly string[] = []): string {
  if (err instanceof Error) {
    const primary = err.stack ?? `${err.name}: ${err.message}`;
    if (err.cause !== undefined) {
      return redact(`${primary}\nCaused by: ${formatRedactedError(err.cause, secrets)}`, secrets);
    }
    return redact(primary, secrets);
  }
  return redact(String(err), secrets);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const secrets = options.secrets ?? [];
  const write = options.write ?? ((chunk: string) => {
    process.stderr.write(chunk);
  });

  const emit = (level: LogLevel, message: string, err?: unknown): void => {
    const suffix = err === undefined ? '' : ` - ${formatRedactedError(err, secrets)}`;
    write(`[planmere-mcp] ${level}: ${redact(message, secrets)}${suffix}\n`);
  };

  return {
    redact: (text: string) => redact(text, secrets),
    info: (message: string) => emit('info', message),
    warn: (message: string) => emit('warn', message),
    error: (message: string, err?: unknown) => emit('error', message, err)
  };
}
