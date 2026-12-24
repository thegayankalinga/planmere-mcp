// FR-10.7, MC-AC34
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { formatFeatureOneLine, formatSpecFind, type FindSpecPart } from '../format/spec-find.js';
import type { SpecQuery } from '../format/spec-short.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import type { McpOperationSummary } from '../operations/list.js';
import { IdResolverCache } from '../resolve/cache.js';
import { evictResolvedCacheEntries, resolveOperationInput } from '../resolve/resolver.js';
import {
  createToolError,
  extractDetail,
  fillPathTemplate,
  isPlainObject,
  validateSchema,
  type JsonSchemaObject
} from './call.js';
import type { EverydayToolDeps } from './everyday.js';

function shortFeatureError(reason: unknown): string {
  if (reason instanceof McpHttpError) {
    return reason.status !== undefined ? `HTTP ${reason.status}` : reason.code ?? 'request failed';
  }
  if (reason instanceof Error) {
    const line = reason.message.split('\n')[0] ?? 'request failed';
    return line.length > 60 ? `${line.slice(0, 57)}...` : line;
  }
  return 'request failed';
}

function appendSkipped(result: CallToolResult, skipped: readonly string[], secrets: readonly string[]): CallToolResult {
  const first = result.content[0];
  if (skipped.length === 0 || !first || first.type !== 'text') return result;
  return {
    ...result,
    content: [{ type: 'text', text: redact(`${first.text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`, secrets) }]
  };
}

export async function handleFindInSpec(
  deps: EverydayToolDeps,
  specOp: McpOperationSummary,
  specSchema: JsonSchemaObject,
  specQuery: SpecQuery,
  rawRestInput: unknown
): Promise<CallToolResult> {
  const find = specQuery.find;
  if (find === undefined) return createToolError('Invalid input: find is required.', deps.secrets);
  if (specQuery.part === 'references') {
    return createToolError('Invalid input: find is only supported for goal, criteria, and requirements.', deps.secrets);
  }

  const extracted = extractDetail(rawRestInput === undefined ? {} : rawRestInput);
  if (!extracted.ok) return createToolError(extracted.error, deps.secrets);

  const cachedOps = deps.operationCache.getCached()?.items ?? [];
  const getFeatureOp = cachedOps.find((op) => op.operationId === 'getFeature');
  const idCache = deps.idCache ?? new IdResolverCache();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await resolveOperationInput({
      client: deps.client,
      cache: idCache,
      operationId: specOp.operationId,
      method: specOp.method,
      pathTemplate: specOp.path,
      inputSchema: specSchema,
      rawInput: extracted.input,
      allowShortcuts: true,
      forceRefresh: attempt > 0
    });
    if (!resolved.ok) return createToolError(resolved.error, deps.secrets);

    const validationError = validateSchema(specSchema, resolved.input);
    if (validationError !== undefined) return createToolError(validationError, deps.secrets);

    const inputRecord = isPlainObject(resolved.input) ? resolved.input : {};
    const pathParams = isPlainObject(inputRecord.path) ? inputRecord.path : undefined;
    const filledSpec = fillPathTemplate(specOp.path, pathParams);
    if (!filledSpec.ok) return createToolError(filledSpec.error, deps.secrets);

    const featureFilled = getFeatureOp ? fillPathTemplate(getFeatureOp.path, pathParams) : undefined;
    const featurePromise =
      getFeatureOp && featureFilled?.ok
        ? deps.client.request<unknown>({ method: getFeatureOp.method, path: featureFilled.path })
        : undefined;

    const [specOutcome, featureOutcome] = await Promise.allSettled([
      deps.client.request<unknown>({ method: specOp.method, path: filledSpec.path }),
      featurePromise ?? Promise.resolve(undefined)
    ]);

    if (specOutcome.status === 'rejected') {
      const err: unknown = specOutcome.reason;
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && resolved.usedCachedId) {
        evictResolvedCacheEntries(idCache, deps.client.cacheScope, resolved);
        continue;
      }
      const message = err instanceof Error ? err.message : String(err);
      return createToolError(message, deps.secrets);
    }

    let featureLine: string | undefined;
    let featureError: string | undefined;
    if (!featurePromise) {
      featureError = 'getFeature not available';
    } else if (featureOutcome.status === 'rejected') {
      featureError = shortFeatureError(featureOutcome.reason);
    } else if (featureOutcome.value !== undefined) {
      featureLine = formatFeatureOneLine(featureOutcome.value.data);
      if (!featureLine) featureError = 'invalid response';
    }

    const formatted = formatSpecFind(specOutcome.value.data, {
      find,
      part: specQuery.part as FindSpecPart | undefined,
      featureLine,
      featureError
    });
    if (!formatted.ok) return createToolError(formatted.error, deps.secrets);

    const result: CallToolResult = {
      content: [{ type: 'text', text: redact(formatted.text, deps.secrets) }]
    };
    return appendSkipped(result, resolved.skippedWorkspaces, deps.secrets);
  }

  return createToolError('Unexpected retry exit', deps.secrets);
}
