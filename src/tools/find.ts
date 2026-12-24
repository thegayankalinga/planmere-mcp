// FR-4.2, FR-4.5, MC-AC17
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpOperationSummary, OperationListCache } from '../operations/list.js';
import {
  createToolError,
  createToolSuccess,
  isPlainObject,
  validateSchema,
  type JsonSchemaObject
} from './call.js';

const DEFAULT_FIND_LIMIT = 20;

const FIND_OPERATIONS_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  properties: {
    words: {
      type: 'string',
      description: 'Space-separated words matched against operationId, summary, path, and tags.'
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 20,
      description: 'Maximum matching operations to return (1 to 20, default 20).'
    }
  },
  additionalProperties: false
};

const FIND_OPERATIONS_TOOL_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  properties: {
    words: { type: 'string' },
    limit: { type: 'integer' }
  }
};

export const FIND_OPERATIONS_TOOL: Tool = {
  name: 'find_operations',
  description: 'Search Planmere operations by words.',
  inputSchema: FIND_OPERATIONS_TOOL_SCHEMA,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  }
};

export interface FindOperationsDeps {
  readonly operationCache: OperationListCache;
  readonly secrets: readonly string[];
  readonly onReload?: (changed: boolean) => Promise<void> | void;
}

function matchesWords(item: McpOperationSummary, tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true;
  }
  const haystack = [item.operationId, item.summary, item.path, ...item.tags]
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function toSummaryItem(item: McpOperationSummary): Record<string, unknown> {
  return {
    operationId: item.operationId,
    method: item.method,
    path: item.path,
    summary: item.summary,
    tags: item.tags,
    access: item.access,
    destructive: item.destructive,
    tool: item.tool
  };
}

function filterOperations(
  items: readonly McpOperationSummary[],
  args: unknown
): { total: number; items: Record<string, unknown>[] } {
  const record = isPlainObject(args) ? args : {};
  const words = typeof record.words === 'string' ? record.words : '';
  const limit = typeof record.limit === 'number' ? record.limit : DEFAULT_FIND_LIMIT;
  const tokens = words
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const matched = items.filter((item) => matchesWords(item, tokens));
  return { total: matched.length, items: matched.slice(0, limit).map(toSummaryItem) };
}

export async function handleFindOperations(
  deps: FindOperationsDeps,
  rawArgs: unknown
): Promise<CallToolResult> {
  const args = rawArgs === undefined ? {} : rawArgs;
  const validationError = validateSchema(FIND_OPERATIONS_SCHEMA as JsonSchemaObject, args);
  if (validationError !== undefined) {
    return createToolError(validationError, deps.secrets);
  }

  const loadResult = await deps.operationCache.getOrReload();
  if (!loadResult.ok) {
    return createToolError(loadResult.error, deps.secrets);
  }

  if (!loadResult.fromCache && deps.onReload) {
    await deps.onReload(loadResult.changed);
  }

  const filtered = filterOperations(loadResult.data.items, args);
  return createToolSuccess(
    { contractVersion: loadResult.data.contractVersion, ...filtered },
    200,
    deps.secrets,
    'full'
  );
}
