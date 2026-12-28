// FR-3.4, FR-3.5, MC-AC20
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { formatGeneralShort } from '../format/general-short.js';
import { formatItemShort } from '../format/item-short.js';
import { formatListShort } from '../format/list-short.js';
import { formatPreviewShort } from '../format/preview-short.js';
import { formatSearchShort } from '../format/search-short.js';
import { formatSpecShort, type SpecQuery } from '../format/spec-short.js';
import type { HttpMethod, HttpRequestOptions, McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import { IdResolverCache } from '../resolve/cache.js';
import { evictResolvedCacheEntries, resolveOperationInput } from '../resolve/resolver.js';

export type JsonSchemaObject = Readonly<Record<string, unknown>>;
export type DetailLevel = 'short' | 'full';

export const DETAIL_PROPERTY_SCHEMA = {
  type: 'string',
  enum: ['short', 'full'],
  description: 'Answer size: short (default) or full.'
} as const;

export type DetailExtractResult =
  | { readonly ok: true; readonly detail: DetailLevel; readonly input: unknown }
  | { readonly ok: false; readonly error: string };

export interface OperationCallTarget {
  readonly operationId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly inputSchema: JsonSchemaObject;
}

export type PathFillResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string };

const PATH_PARAM_PATTERN = /\{([A-Za-z0-9_.-]+)\}/g;

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  validateFormats: false,
  logger: false
});

const validatorCache = new WeakMap<object, ValidateFunction>();

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getValidator(schema: JsonSchemaObject): ValidateFunction {
  const existing = validatorCache.get(schema);
  if (existing) {
    return existing;
  }
  const compiled = ajv.compile(schema);
  validatorCache.set(schema, compiled);
  return compiled;
}

function formatInstancePath(instancePath: string): string {
  return instancePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('.');
}

function formatSingleError(err: ErrorObject): string {
  const basePath = formatInstancePath(err.instancePath);
  if (err.keyword === 'required') {
    const missing = (err.params as { missingProperty?: unknown }).missingProperty;
    if (typeof missing === 'string') {
      const field = basePath ? `${basePath}.${missing}` : missing;
      return `${field}: missing required field`;
    }
  }
  if (err.keyword === 'additionalProperties') {
    const extra = (err.params as { additionalProperty?: unknown }).additionalProperty;
    if (typeof extra === 'string') {
      const field = basePath ? `${basePath}.${extra}` : extra;
      return `${field}: unexpected field`;
    }
  }
  const field = basePath || 'input';
  return `${field}: ${err.message ?? 'invalid value'}`;
}

export function validateSchema(schema: JsonSchemaObject, data: unknown): string | undefined {
  let validate: ValidateFunction;
  try {
    validate = getValidator(schema);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Invalid operation schema: ${detail}`;
  }

  if (validate(data)) {
    return undefined;
  }

  const errors = validate.errors ?? [];
  if (errors.length === 0) {
    return 'Invalid input.';
  }
  return `Invalid input: ${errors.map(formatSingleError).join('; ')}`;
}

export function fillPathTemplate(
  pathTemplate: string,
  pathParams: Readonly<Record<string, unknown>> | undefined
): PathFillResult {
  let failure: string | undefined;

  const filled = pathTemplate.replace(PATH_PARAM_PATTERN, (_match, rawName: string) => {
    if (failure !== undefined) {
      return '';
    }
    const rawValue = pathParams?.[rawName];
    if (
      rawValue === undefined ||
      rawValue === null ||
      (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean')
    ) {
      failure = `Invalid input: path.${rawName}: missing required path parameter`;
      return '';
    }

    const stringValue = String(rawValue);
    if (stringValue.length === 0 || stringValue === '.' || stringValue === '..') {
      failure = `Invalid input: path.${rawName}: invalid path parameter value`;
      return '';
    }
    return encodeURIComponent(stringValue);
  });

  if (failure !== undefined) {
    return { ok: false, error: failure };
  }
  return { ok: true, path: filled };
}

export function withDetailProperty(schema: Tool['inputSchema']): Tool['inputSchema'] {
  const existingProps = isPlainObject(schema.properties) ? schema.properties : {};
  return {
    ...schema,
    properties: {
      ...existingProps,
      detail: DETAIL_PROPERTY_SCHEMA
    }
  };
}

export function extractDetail(rawInput: unknown): DetailExtractResult {
  if (!isPlainObject(rawInput) || rawInput.detail === undefined) {
    return { ok: true, detail: 'short', input: rawInput };
  }
  const value = rawInput.detail;
  if (value !== 'short' && value !== 'full') {
    return { ok: false, error: 'Invalid input: detail: must be "short" or "full"' };
  }
  const rest: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(rawInput)) {
    if (key !== 'detail') {
      rest[key] = entry;
    }
  }
  return { ok: true, detail: value, input: rest };
}

export function createToolError(
  message: string,
  secrets: readonly string[] = []
): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: redact(message, secrets) }]
  };
}

export interface ToolSuccessContext {
  readonly method?: HttpMethod | undefined;
  readonly body?: unknown;
  readonly specQuery?: SpecQuery | undefined;
}

export function createToolSuccess(
  data: unknown,
  status?: number,
  secrets: readonly string[] = [],
  detail: DetailLevel = 'short',
  operationId?: string,
  context?: ToolSuccessContext
): CallToolResult {
  const payload = data === undefined ? { status: status ?? 204 } : data;
  if (operationId === 'getFeatureSpec' || context?.specQuery !== undefined) {
    const specResult = formatSpecShort(payload, context?.specQuery, detail);
    if (specResult !== undefined) {
      return specResult.ok
        ? { content: [{ type: 'text', text: redact(specResult.text, secrets) }] }
        : createToolError(specResult.error, secrets);
    }
  }
  const text =
    detail === 'full'
      ? JSON.stringify(payload)
      : (formatPreviewShort(payload) ??
        formatSearchShort(payload, operationId) ??
        formatListShort(payload, operationId) ??
        formatItemShort(payload, {
          method: context?.method,
          body: context?.body,
          operationId
        }) ??
        formatGeneralShort(payload));
  return {
    content: [{ type: 'text', text: redact(text, secrets) }]
  };
}

export interface CallOperationOptions {
  readonly idCache?: IdResolverCache;
  readonly allowShortcuts?: boolean;
  readonly specQuery?: SpecQuery;
}

const fallbackIdCaches = new WeakMap<McpHttpClient, IdResolverCache>();

function getIdCache(client: McpHttpClient, explicit?: IdResolverCache): IdResolverCache {
  if (explicit) return explicit;
  const existing = fallbackIdCaches.get(client);
  if (existing) return existing;
  const created = new IdResolverCache();
  fallbackIdCaches.set(client, created);
  return created;
}

function appendSkippedNote(result: CallToolResult, skipped: readonly string[], secrets: readonly string[]): CallToolResult {
  const first = result.content[0];
  if (skipped.length === 0 || !first || first.type !== 'text') return result;
  return { ...result, content: [{ type: 'text', text: redact(`${first.text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`, secrets) }] };
}

export async function callOperation(
  client: McpHttpClient,
  operation: OperationCallTarget,
  rawInput: unknown,
  secrets: readonly string[] = [],
  options: CallOperationOptions = {}
): Promise<CallToolResult> {
  const extracted = extractDetail(rawInput === undefined ? {} : rawInput);
  if (!extracted.ok) return createToolError(extracted.error, secrets);
  const idCache = getIdCache(client, options.idCache);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await resolveOperationInput({
      client, cache: idCache, operationId: operation.operationId, method: operation.method,
      pathTemplate: operation.path, inputSchema: operation.inputSchema,
      rawInput: extracted.input, allowShortcuts: options.allowShortcuts === true, forceRefresh: attempt > 0
    });
    if (!resolved.ok) return createToolError(resolved.error, secrets);

    const validationError = validateSchema(operation.inputSchema, resolved.input);
    if (validationError !== undefined) return createToolError(validationError, secrets);

    const inputRecord = isPlainObject(resolved.input) ? resolved.input : {};
    const pathParams = isPlainObject(inputRecord.path) ? inputRecord.path : undefined;
    const queryParams = isPlainObject(inputRecord.query) ? inputRecord.query : undefined;
    const filled = fillPathTemplate(operation.path, pathParams);
    if (!filled.ok) return createToolError(filled.error, secrets);

    const requestOptions: HttpRequestOptions = {
      method: operation.method,
      path: filled.path,
      ...(queryParams !== undefined ? { query: queryParams } : {}),
      ...(inputRecord.body !== undefined ? { body: inputRecord.body } : {})
    };

    try {
      const response = await client.request<unknown>(requestOptions);
      const result = createToolSuccess(response.data, response.status, secrets, extracted.detail, operation.operationId, { method: operation.method, body: inputRecord.body, specQuery: options.specQuery });
      return appendSkippedNote(result, resolved.skippedWorkspaces, secrets);
    } catch (err) {
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && resolved.usedCachedId) {
        evictResolvedCacheEntries(idCache, client.cacheScope, resolved);
        continue;
      }
      const base = err instanceof McpHttpError ? err.message : err instanceof Error ? err.message : String(err);
      const unclear = !(err instanceof McpHttpError) || err.status === undefined || err.status >= 500;
      const message = unclear && resolved.createId
        ? `${base}\nUnclear result: the item may or may not have been created. Retry with body.id "${resolved.createId}" so nothing is created twice.`
        : base;
      return createToolError(message, secrets);
    }
  }
  return createToolError('Unexpected retry exit', secrets);
}
