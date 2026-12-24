// FR-2.1, FR-2.4, FR-3.3, FR-3.4, MC-AC20
import { createHash } from 'node:crypto';
import { redact, type Logger } from '../log.js';
import { getSettingsSecrets, readPackageVersion, type Settings } from '../settings.js';
import {
  McpHttpError,
  createHttpError,
  parseProblem,
  parseRetryAfterSeconds
} from './errors.js';

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_SECONDS = 5;

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface HttpRequestOptions {
  readonly method: HttpMethod;
  readonly path: string;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

export interface HttpResponse<T = unknown> {
  readonly status: number;
  readonly headers: Headers;
  readonly data: T;
}

export interface HttpClientOptions {
  readonly clientVersion?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly logger?: Logger;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function normalizeMcpPath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  if (withSlash === '/mcp/v1' || withSlash.startsWith('/mcp/v1/')) {
    return withSlash;
  }
  if (withSlash === '/v1' || withSlash.startsWith('/v1/')) {
    return `/mcp${withSlash}`;
  }
  return `/mcp/v1${withSlash}`;
}

function buildUrl(host: string, path: string, query?: Readonly<Record<string, unknown>>): string {
  const url = new URL(`${host}${normalizeMcpPath(path)}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== undefined) {
            url.searchParams.append(key, String(item));
          }
        }
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function parseErrorBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

async function parseSuccessBody<T>(response: Response): Promise<T> {
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  const text = await response.text();
  if (text.length === 0) {
    return undefined as T;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('json')) {
    return JSON.parse(text) as T;
  }
  return text as T;
}

export class McpHttpClient {
  readonly cacheScope: string;
  private readonly settings: Settings;
  private readonly secrets: readonly string[];
  private readonly clientVersion: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: Logger | undefined;

  constructor(settings: Settings, options: HttpClientOptions = {}) {
    this.settings = settings;
    this.cacheScope = createHash('sha256').update(settings.mcpKey).digest('hex');
    this.secrets = getSettingsSecrets(settings);
    this.clientVersion = options.clientVersion ?? readPackageVersion();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger;
  }

  async request<T = unknown>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const url = buildUrl(this.settings.host, options.path, options.query);
    const headers = this.buildHeaders(options.body !== undefined);
    const serializedBody = options.body === undefined ? undefined : JSON.stringify(options.body);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await this.executeOnce(url, options.method, headers, serializedBody);
      if (response.ok) {
        return {
          status: response.status,
          headers: response.headers,
          data: await parseSuccessBody<T>(response)
        };
      }

      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
      if (await this.shouldRetry503(attempt, response, retryAfterSeconds)) {
        continue;
      }

      throw await this.buildError(response, retryAfterSeconds);
    }

    throw new McpHttpError('Unexpected retry exit');
  }

  private async shouldRetry503(
    attempt: number,
    response: Response,
    retryAfterSeconds: number | undefined
  ): Promise<boolean> {
    if (
      attempt !== 0 ||
      response.status !== 503 ||
      retryAfterSeconds === undefined ||
      retryAfterSeconds > MAX_RETRY_AFTER_SECONDS
    ) {
      return false;
    }
    await response.body?.cancel().catch(() => {});
    this.logger?.warn(`503 received, retrying once after ${retryAfterSeconds} s`);
    await this.sleep(retryAfterSeconds * 1000);
    return true;
  }

  private async buildError(
    response: Response,
    retryAfterSeconds: number | undefined
  ): Promise<McpHttpError> {
    const problem = parseProblem(await parseErrorBody(response));
    return createHttpError({
      status: response.status,
      statusText: response.statusText,
      secrets: this.secrets,
      ...(problem !== undefined ? { problem } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
    });
  }

  private buildHeaders(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.settings.mcpKey}`,
      'X-Client': `mcp ${this.clientVersion}`,
      Accept: 'application/json'
    };
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.settings.cfAccess) {
      headers['CF-Access-Client-Id'] = this.settings.cfAccess.clientId;
      headers['CF-Access-Client-Secret'] = this.settings.cfAccess.clientSecret;
    }
    return headers;
  }

  private async executeOnce(
    url: string,
    method: HttpMethod,
    headers: Record<string, string>,
    body: string | undefined
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const init: RequestInit = { method, headers, signal: controller.signal };
      if (body !== undefined) {
        init.body = body;
      }
      return await this.fetchFn(url, init);
    } catch (err) {
      if (controller.signal.aborted) {
        const seconds = Math.max(1, Math.round(this.timeoutMs / 1000));
        throw new McpHttpError(`Request to Planmere timed out after ${seconds} s.`);
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new McpHttpError(
        redact(`Network error communicating with Planmere: ${detail}`, this.secrets)
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
