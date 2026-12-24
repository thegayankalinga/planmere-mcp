// FR-3.5, FR-4.5, FR-4.6
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import type { McpOperationDetail, OperationListCache } from '../operations/list.js';
import type { IdResolverCache } from '../resolve/cache.js';
import {
  DETAIL_PROPERTY_SCHEMA,
  callOperation,
  createToolError,
  isPlainObject,
  validateSchema,
  type JsonSchemaObject
} from './call.js';
import { fetchOperationDetail } from './describe.js';

const RUN_OPERATION_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  required: ['operationId'],
  properties: {
    operationId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'OpenAPI operationId to execute.'
    },
    path: {
      type: 'object',
      description: 'Path template parameter values.'
    },
    query: {
      type: 'object',
      description: 'Query string parameter values.'
    },
    body: {
      description: 'JSON request body payload.'
    },
    workspace: {
      type: 'string',
      description: 'Workspace name or ID when a project code exists in several workspaces.'
    },
    detail: DETAIL_PROPERTY_SCHEMA
  },
  additionalProperties: false
};

const RUN_OPERATION_TOOL_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  required: ['operationId'],
  properties: {
    operationId: { type: 'string' },
    path: { type: 'object' },
    query: { type: 'object' },
    body: {},
    workspace: { type: 'string' },
    detail: { type: 'string', enum: ['short', 'full'] }
  }
};

export const RUN_OPERATION_TOOL: Tool = {
  name: 'run_operation',
  description: 'Run a Planmere operation by ID.',
  inputSchema: RUN_OPERATION_TOOL_SCHEMA,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false
  }
};

export interface RunOperationDeps {
  readonly client: McpHttpClient;
  readonly operationCache: OperationListCache;
  readonly detailCache: Map<string, McpOperationDetail>;
  readonly idCache?: IdResolverCache;
  readonly secrets: readonly string[];
}

function buildOperationInput(args: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (args.path !== undefined) {
    input.path = args.path;
  }
  if (args.query !== undefined) {
    input.query = args.query;
  }
  if (args.body !== undefined) {
    input.body = args.body;
  }
  if (args.workspace !== undefined) {
    input.workspace = args.workspace;
  }
  if (args.detail !== undefined) {
    input.detail = args.detail;
  }
  return input;
}

async function resolveOperationSchema(
  deps: RunOperationDeps,
  operationId: string,
  summarySchema: unknown
): Promise<{ readonly ok: true; readonly schema: JsonSchemaObject } | { readonly ok: false; readonly error: string }> {
  if (isPlainObject(summarySchema)) {
    return { ok: true, schema: summarySchema };
  }
  try {
    const detail = await fetchOperationDetail(deps.client, deps.detailCache, operationId);
    return { ok: true, schema: detail.inputSchema };
  } catch (err) {
    const message =
      err instanceof McpHttpError ? err.message : err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

export async function handleRunOperation(
  deps: RunOperationDeps,
  rawArgs: unknown
): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.',
      deps.secrets
    );
  }

  const args = rawArgs === undefined ? {} : rawArgs;
  const validationError = validateSchema(RUN_OPERATION_SCHEMA as JsonSchemaObject, args);
  if (validationError !== undefined) {
    return createToolError(validationError, deps.secrets);
  }

  const record = args as Record<string, unknown>;
  const operationId = record.operationId as string;
  const summary = cached.items.find((item) => item.operationId === operationId);
  if (summary === undefined) {
    return createToolError(
      `Unknown operation: ${operationId}. Use find_operations to list available operations.`,
      deps.secrets
    );
  }

  const resolved = await resolveOperationSchema(deps, operationId, summary.inputSchema);
  if (!resolved.ok) {
    return createToolError(resolved.error, deps.secrets);
  }

  return callOperation(
    deps.client,
    { operationId: summary.operationId, method: summary.method, path: summary.path, inputSchema: resolved.schema },
    buildOperationInput(record),
    deps.secrets,
    { allowShortcuts: false, ...(deps.idCache ? { idCache: deps.idCache } : {}) }
  );
}
