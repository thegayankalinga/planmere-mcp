// FR-4.4, FR-4.6, MC-AC18
import type { CallToolResult, Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { extractSpecQuery, type SpecQuery } from '../format/spec-short.js';
import type { McpHttpClient } from '../http/client.js';
import type {
  McpOperationDetail,
  McpOperationSummary,
  OperationListCache
} from '../operations/list.js';
import type { IdResolverCache } from '../resolve/cache.js';
import {
  callOperation,
  createToolError,
  isPlainObject,
  type JsonSchemaObject
} from './call.js';
import { CHANGE_SPEC_PART_TOOL } from './change-spec-part.js';
import { cleanDescription, compactEverydayInputSchema } from './compact-schema.js';
import { CREATE_TASK_GROUP_TOOL } from './create-task-group.js';
import type { PendingTaskGroupStore } from './create-task-group-store.js';
import { fetchOperationDetail } from './describe.js';
import { FINISH_TOOL } from './finish.js';
import { handleFindInSpec } from './spec-find.js';
import { TICK_STEP_TOOL } from './tick-step.js';
import { WHAT_CHANGED_TOOL } from './what-changed.js';
import { WHAT_IS_NEXT_TOOL } from './what-is-next.js';

const RESERVED_GENERIC_TOOLS = new Set(['find_operations', 'describe_operation', 'run_operation']);

export interface EverydayToolDeps {
  readonly client: McpHttpClient;
  readonly operationCache: OperationListCache;
  readonly detailCache: Map<string, McpOperationDetail>;
  readonly idCache?: IdResolverCache;
  readonly pendingTaskGroups?: PendingTaskGroupStore;
  readonly secrets: readonly string[];
}

export function buildOperationAnnotations(
  operation: Pick<McpOperationSummary, 'access' | 'destructive' | 'method'>
): ToolAnnotations {
  if (operation.access === 'read') {
    return {
      readOnlyHint: true,
      openWorldHint: false
    };
  }
  return {
    destructiveHint: operation.destructive,
    ...(operation.method === 'PUT' ? { idempotentHint: true } : {}),
    openWorldHint: false
  };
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
      description: cleanDescription(item.summary),
      inputSchema: compactEverydayInputSchema(item.inputSchema, item.path, item.tool),
      annotations: buildOperationAnnotations(item)
    });
  }
  if (
    items.some((item) => item.operationId === 'getFeatureSpec') &&
    items.some((item) => item.operationId === 'updateFeatureSpec')
  ) {
    tools.push(CHANGE_SPEC_PART_TOOL);
  }
  if (
    items.some((item) => item.operationId === 'changeFeatureStatus') ||
    items.some((item) => item.operationId === 'completeProjectTask')
  ) {
    tools.push(FINISH_TOOL);
  }
  if (items.some((item) => item.operationId === 'listProjectActivity')) {
    tools.push(WHAT_CHANGED_TOOL);
  }
  if (items.some((item) => item.operationId === 'getMyUpNext')) {
    tools.push(WHAT_IS_NEXT_TOOL);
  }
  if (items.some((item) => item.operationId === 'tickTaskStep')) {
    tools.push(TICK_STEP_TOOL);
  }
  if (items.some((item) => item.operationId === 'createTaskGroup')) {
    tools.push(CREATE_TASK_GROUP_TOOL);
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

export async function resolveToolInputSchema(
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

  let callArgs = args;
  let specQuery: SpecQuery | undefined;
  if (operation.operationId === 'getFeatureSpec') {
    const specExtract = extractSpecQuery(args);
    if (!specExtract.ok) {
      return createToolError(specExtract.error, deps.secrets);
    }
    if (specExtract.query.find !== undefined) {
      return handleFindInSpec(deps, operation, resolved.schema, specExtract.query, specExtract.input);
    }
    callArgs = specExtract.input;
    specQuery = specExtract.query;
  }

  return callOperation(
    deps.client,
    {
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      inputSchema: resolved.schema
    },
    callArgs,
    deps.secrets,
    {
      allowShortcuts: true,
      ...(deps.idCache ? { idCache: deps.idCache } : {}),
      ...(specQuery ? { specQuery } : {})
    }
  );
}
