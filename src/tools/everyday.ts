// FR-4.4, FR-4.6, MC-AC18
import type { CallToolResult, Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { McpHttpClient } from '../http/client.js';
import type {
  McpOperationDetail,
  McpOperationSummary,
  OperationListCache
} from '../operations/list.js';
import type { IdResolverCache } from '../resolve/cache.js';
import { getOperationPathMeta } from '../resolve/resolver.js';
import {
  callOperation,
  createToolError,
  isPlainObject,
  withDetailProperty,
  type JsonSchemaObject
} from './call.js';
import { fetchOperationDetail } from './describe.js';

const RESERVED_GENERIC_TOOLS = new Set(['find_operations', 'describe_operation', 'run_operation']);

const EMPTY_OBJECT_SCHEMA: Tool['inputSchema'] = {
  type: 'object',
  properties: {},
  additionalProperties: false
};

export interface EverydayToolDeps {
  readonly client: McpHttpClient;
  readonly operationCache: OperationListCache;
  readonly detailCache: Map<string, McpOperationDetail>;
  readonly idCache?: IdResolverCache;
  readonly secrets: readonly string[];
}

export function buildOperationAnnotations(
  operation: Pick<McpOperationSummary, 'access' | 'destructive' | 'method'>
): ToolAnnotations {
  return {
    readOnlyHint: operation.access === 'read',
    destructiveHint: operation.destructive,
    idempotentHint: operation.method === 'GET' || operation.method === 'PUT',
    openWorldHint: false
  };
}

function toToolInputSchema(
  schema: McpOperationSummary['inputSchema'],
  pathTemplate: string
): Tool['inputSchema'] {
  const base =
    isPlainObject(schema) && schema.type === 'object'
      ? (schema as Tool['inputSchema'])
      : EMPTY_OBJECT_SCHEMA;
  const withDetail = withDetailProperty(base);
  const meta = getOperationPathMeta(pathTemplate);
  if (!meta.hasWorkspaceId && !meta.hasProjectId && !meta.itemParam) {
    return withDetail;
  }
  const existingProps = (
    isPlainObject(withDetail.properties) ? withDetail.properties : {}
  ) as Record<string, object>;
  const extras: Record<string, object> = {};
  if (meta.hasWorkspaceId) {
    extras.workspace = { type: 'string', description: 'Workspace name or ID.' };
  }
  if (meta.hasProjectId) {
    extras.project = { type: 'string', description: 'Project code or ID.' };
  }
  if (meta.itemParam) {
    extras.item = { type: 'string', description: 'Item code or ID.' };
  }
  return { ...withDetail, properties: { ...existingProps, ...extras } };
}

export function buildEverydayTools(items: readonly McpOperationSummary[]): Tool[] {
  const tools: Tool[] = [];
  for (const item of items) {
    if (
      typeof item.tool !== 'string' ||
      item.tool.length === 0 ||
      RESERVED_GENERIC_TOOLS.has(item.tool)
    ) {
      continue;
    }
    tools.push({
      name: item.tool,
      description: item.summary,
      inputSchema: toToolInputSchema(item.inputSchema, item.path),
      annotations: buildOperationAnnotations(item)
    });
  }
  return tools;
}

export function everydayToolsSignature(tools: readonly Tool[]): string {
  return JSON.stringify(
    tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations
    }))
  );
}

export function findEverydayOperation(
  items: readonly McpOperationSummary[],
  toolName: string
): McpOperationSummary | undefined {
  return items.find((item) => item.tool === toolName);
}

async function resolveToolInputSchema(
  deps: EverydayToolDeps,
  operation: McpOperationSummary
): Promise<{ readonly ok: true; readonly schema: JsonSchemaObject } | { readonly ok: false; readonly error: string }> {
  if (isPlainObject(operation.inputSchema)) {
    return { ok: true, schema: operation.inputSchema };
  }
  try {
    const detail = await fetchOperationDetail(deps.client, deps.detailCache, operation.operationId);
    return { ok: true, schema: detail.inputSchema };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function handleEverydayTool(
  deps: EverydayToolDeps,
  toolName: string,
  args: unknown
): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    const startupError =
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.';
    return createToolError(startupError, deps.secrets);
  }

  const operation = findEverydayOperation(cached.items, toolName);
  if (operation === undefined) {
    return createToolError(`Unknown tool: ${toolName}`, deps.secrets);
  }

  const resolved = await resolveToolInputSchema(deps, operation);
  if (!resolved.ok) {
    return createToolError(resolved.error, deps.secrets);
  }

  return callOperation(
    deps.client,
    {
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      inputSchema: resolved.schema
    },
    args,
    deps.secrets,
    { allowShortcuts: true, ...(deps.idCache ? { idCache: deps.idCache } : {}) }
  );
}
