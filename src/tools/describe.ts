// FR-4.1, FR-4.5
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import type { McpOperationDetail, OperationListCache } from '../operations/list.js';
import {
  createToolError,
  createToolSuccess,
  isPlainObject,
  validateSchema,
  type JsonSchemaObject
} from './call.js';

const DESCRIBE_OPERATION_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  required: ['operationId'],
  properties: {
    operationId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'OpenAPI operationId to describe.'
    }
  },
  additionalProperties: false
};

const DESCRIBE_OPERATION_TOOL_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  required: ['operationId'],
  properties: {
    operationId: { type: 'string' }
  }
};

export const DESCRIBE_OPERATION_TOOL: Tool = {
  name: 'describe_operation',
  description: 'Get full schema for an operation.',
  inputSchema: DESCRIBE_OPERATION_TOOL_SCHEMA,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  }
};

export interface DescribeOperationDeps {
  readonly client: McpHttpClient;
  readonly operationCache: OperationListCache;
  readonly detailCache: Map<string, McpOperationDetail>;
  readonly secrets: readonly string[];
}

function isOperationDetail(value: unknown): value is McpOperationDetail {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.operationId === 'string' &&
    typeof value.method === 'string' &&
    typeof value.path === 'string' &&
    isPlainObject(value.inputSchema)
  );
}

export async function fetchOperationDetail(
  client: McpHttpClient,
  detailCache: Map<string, McpOperationDetail>,
  operationId: string
): Promise<McpOperationDetail> {
  const cached = detailCache.get(operationId);
  if (cached !== undefined) {
    return cached;
  }

  const response = await client.request<unknown>({
    method: 'GET',
    path: `/mcp/v1/operations/${encodeURIComponent(operationId)}`
  });

  if (!isOperationDetail(response.data)) {
    throw new McpHttpError('Invalid operation detail response from Planmere.');
  }

  detailCache.set(operationId, response.data);
  return response.data;
}

export async function handleDescribeOperation(
  deps: DescribeOperationDeps,
  rawArgs: unknown
): Promise<CallToolResult> {
  if (deps.operationCache.getCached() === undefined) {
    const startupError =
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.';
    return createToolError(startupError, deps.secrets);
  }

  const args = rawArgs === undefined ? {} : rawArgs;
  const validationError = validateSchema(DESCRIBE_OPERATION_SCHEMA as JsonSchemaObject, args);
  if (validationError !== undefined) {
    return createToolError(validationError, deps.secrets);
  }

  const operationId = (args as { operationId: string }).operationId;
  try {
    const detail = await fetchOperationDetail(deps.client, deps.detailCache, operationId);
    return createToolSuccess(detail, 200, deps.secrets, 'full');
  } catch (err) {
    if (err instanceof McpHttpError) {
      return createToolError(err.message, deps.secrets);
    }
    const detail = err instanceof Error ? err.message : String(err);
    return createToolError(detail, deps.secrets);
  }
}
