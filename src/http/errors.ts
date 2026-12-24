// FR-3.3, FR-3.4, MC-AC20
import type { components } from '../api/schema.d.ts';
import { redact } from '../log.js';

export type Problem = components['schemas']['Problem'];

const UNAUTHORIZED_TEXT =
  'The Planmere MCP key is invalid, expired or revoked. Make a new key in Planmere Settings > MCP.';
const UPDATE_REQUIRED_TEXT =
  'This Planmere MCP program is too old. Update it: npx -y @planmere/mcp@latest, or download the new planmere.mcpb.';
const DIGITS_ONLY = /^\d+$/;

export interface McpHttpErrorOptions {
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  readonly problem?: Problem;
}

export class McpHttpError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly problem: Problem | undefined;

  constructor(message: string, options: McpHttpErrorOptions = {}) {
    super(message);
    this.name = 'McpHttpError';
    this.status = options.status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.problem = options.problem;
  }
}

export function parseRetryAfterSeconds(
  headerValue: string | null | undefined,
  nowMs: number = Date.now()
): number | undefined {
  const trimmed = headerValue?.trim();
  if (!trimmed) {
    return undefined;
  }

  if (DIGITS_ONLY.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) {
    return undefined;
  }

  return Math.max(0, Math.ceil((parsedDate - nowMs) / 1000));
}

export function parseProblem(body: unknown): Problem | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  if (
    typeof record.title !== 'string' ||
    typeof record.status !== 'number' ||
    typeof record.code !== 'string'
  ) {
    return undefined;
  }
  if (record.detail !== undefined && typeof record.detail !== 'string') {
    return undefined;
  }
  return record as unknown as Problem;
}

export function formatProblemText(
  status: number,
  problem: Problem | undefined,
  statusText: string,
  retryAfterSeconds: number | undefined,
  secrets: readonly string[] = []
): string {
  if (status === 401) {
    return UNAUTHORIZED_TEXT;
  }
  if (status === 426) {
    return UPDATE_REQUIRED_TEXT;
  }

  let base: string;
  if (problem) {
    const detailPart = problem.detail ? ` - ${problem.detail}` : '';
    base = `${problem.status} ${problem.code}: ${problem.title}${detailPart}`;
  } else {
    const fallback = statusText.trim() || 'Request failed';
    base = `${status}: ${fallback}`;
  }

  if ((status === 429 || status === 503) && retryAfterSeconds !== undefined) {
    base = `${base} - try again in ${retryAfterSeconds} s`;
  }

  const lines = [base];
  if (problem?.errors && problem.errors.length > 0) {
    for (const fieldError of problem.errors) {
      lines.push(`${fieldError.field}: ${fieldError.message} (${fieldError.code})`);
    }
  }
  if (status === 409 && problem?.code === 'preview_stale') {
    lines.push(
      'The schedule changed since the preview. Run the preview again with dryRun: true, then retry with the new basedOnVersion.'
    );
  } else if (status === 409 && problem?.code === 'spec_changed') {
    lines.push(
      'Someone saved this spec in between. Read it again with get_feature_spec, then retry with the new version.'
    );
  }

  return redact(lines.join('\n'), secrets);
}

export function createHttpError(params: {
  readonly status: number;
  readonly statusText: string;
  readonly problem?: Problem;
  readonly retryAfterSeconds?: number;
  readonly secrets?: readonly string[];
}): McpHttpError {
  const message = formatProblemText(
    params.status,
    params.problem,
    params.statusText,
    params.retryAfterSeconds,
    params.secrets
  );

  const errorOptions: {
    status: number;
    code?: string;
    retryAfterSeconds?: number;
    problem?: Problem;
  } = { status: params.status };

  if (params.problem !== undefined) {
    errorOptions.code = params.problem.code;
    errorOptions.problem = params.problem;
  }
  if (params.retryAfterSeconds !== undefined) {
    errorOptions.retryAfterSeconds = params.retryAfterSeconds;
  }

  return new McpHttpError(message, errorOptions);
}
