// FR-4.1, FR-4.2
import type { components } from '../api/schema.d.ts';
import type { McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';

export type McpOperationsResponse = components['schemas']['McpOperationsResponse'];
export type McpOperationSummary = components['schemas']['McpOperationSummary'];
export type McpOperationDetail = components['schemas']['McpOperationDetail'];

export const OPERATIONS_CACHE_TTL_MS = 10 * 60 * 1000;

export type OperationsLoadResult =
  | {
      readonly ok: true;
      readonly data: McpOperationsResponse;
      readonly fromCache: boolean;
      readonly changed: boolean;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface OperationListCacheOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

function isOperationsResponse(value: unknown): value is McpOperationsResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.contractVersion === 'string' && Array.isArray(record.items);
}

function listSignature(response: McpOperationsResponse): string {
  const items = response.items
    .map((item) => `${item.operationId}:${item.tool ?? ''}:${item.method}:${item.path}`)
    .join('|');
  return `${response.contractVersion}::${items}`;
}

export class OperationListCache {
  private readonly client: McpHttpClient;
  private readonly ttlMs: number;
  private readonly now: () => number;

  private cached: McpOperationsResponse | undefined;
  private cachedSignature: string | undefined;
  private loadedAt: number | undefined;
  private lastError: string | undefined;

  constructor(client: McpHttpClient, options: OperationListCacheOptions = {}) {
    this.client = client;
    this.ttlMs = options.ttlMs ?? OPERATIONS_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  getCached(): McpOperationsResponse | undefined {
    return this.cached;
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  isStale(): boolean {
    if (this.cached === undefined || this.loadedAt === undefined) {
      return true;
    }
    return this.now() - this.loadedAt >= this.ttlMs;
  }

  async load(): Promise<OperationsLoadResult> {
    try {
      const response = await this.client.request<unknown>({
        method: 'GET',
        path: '/mcp/v1/operations'
      });

      if (!isOperationsResponse(response.data)) {
        const error = 'Invalid operation list response from Planmere.';
        this.lastError = error;
        return { ok: false, error };
      }

      const nextSignature = listSignature(response.data);
      const changed =
        this.cachedSignature !== undefined && this.cachedSignature !== nextSignature;

      this.cached = response.data;
      this.cachedSignature = nextSignature;
      this.loadedAt = this.now();
      this.lastError = undefined;

      return { ok: true, data: response.data, fromCache: false, changed };
    } catch (err) {
      const error = err instanceof McpHttpError ? err.message : String(err);
      this.lastError = error;
      return { ok: false, error };
    }
  }

  async getOrReload(forceRefresh = false): Promise<OperationsLoadResult> {
    if (!forceRefresh && this.cached !== undefined && !this.isStale()) {
      return { ok: true, data: this.cached, fromCache: true, changed: false };
    }
    return this.load();
  }
}
