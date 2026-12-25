// FR-4.6, FR-10.9, MC-AC30
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import type { McpOperationSummary } from '../operations/list.js';
import { IdResolverCache } from '../resolve/cache.js';
import { formatItemCode, isUuid, splitCombinedCode } from '../resolve/codes.js';
import { evictResolvedCacheEntries, resolveOperationInput } from '../resolve/resolver.js';
import {
  createToolError,
  createToolSuccess,
  extractDetail,
  fillPathTemplate,
  isPlainObject,
  validateSchema,
  type DetailLevel
} from './call.js';
import { resolveToolInputSchema, type EverydayToolDeps } from './everyday.js';

const ALLOWED_ARGS = new Set(['workspace', 'project', 'item', 'date', 'group', 'detail']);
const FEATURE_CODE_RE = /^F-?\d+$/i;
const TASK_CODE_RE = /^T-?\d+$/i;

export const FINISH_TOOL: Tool = {
  name: 'finish',
  description: 'Mark a feature (with tracks) or task done.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string' },
      project: { type: 'string' },
      item: { type: 'string' },
      date: { type: 'string' },
      group: { type: 'boolean' },
      detail: { type: 'string', enum: ['short', 'full'] }
    },
    required: ['project', 'item']
  },
  annotations: { destructiveHint: false, openWorldHint: false }
};

interface ParsedFinishArgs {
  readonly workspace: string | undefined;
  readonly project: string;
  readonly item: string;
  readonly date: string | undefined;
  readonly group: boolean | undefined;
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function parseFinishArgs(rawArgs: unknown): { ok: true; value: ParsedFinishArgs } | { ok: false; error: string } {
  const detailRes = extractDetail(rawArgs === undefined ? {} : rawArgs);
  if (!detailRes.ok) return detailRes;
  if (!isPlainObject(detailRes.input)) return { ok: false, error: 'Invalid input: expected an object.' };
  const input = detailRes.input;
  for (const key of Object.keys(input)) {
    if (!ALLOWED_ARGS.has(key)) return { ok: false, error: `Invalid input: ${key}: unexpected field` };
  }

  const rawWorkspace = getOwn(input, 'workspace');
  let workspace: string | undefined;
  if (rawWorkspace !== undefined) {
    workspace = asNonEmpty(rawWorkspace);
    if (!workspace) return { ok: false, error: 'Invalid input: workspace: must be a non-empty string' };
  }

  const rawDate = getOwn(input, 'date');
  let date: string | undefined;
  if (rawDate !== undefined) {
    date = asNonEmpty(rawDate);
    if (!date) return { ok: false, error: 'Invalid input: date: must be a non-empty string' };
  }

  const rawGroup = getOwn(input, 'group');
  if (rawGroup !== undefined && typeof rawGroup !== 'boolean') {
    return { ok: false, error: 'Invalid input: group: must be a boolean' };
  }

  let project = asNonEmpty(getOwn(input, 'project'));
  let item = asNonEmpty(getOwn(input, 'item'));
  if (!project && item) {
    const split = splitCombinedCode(item);
    if (split) {
      project = split.project;
      item = split.item;
    }
  }
  if (!project) return { ok: false, error: 'Invalid input: project: missing required field' };
  if (!item) return { ok: false, error: 'Invalid input: item: missing required field' };

  return { ok: true, value: { workspace, project, item, date, group: rawGroup, detail: detailRes.detail } };
}

function appendSkipped(result: CallToolResult, skipped: readonly string[], secrets: readonly string[]): CallToolResult {
  const first = result.content[0];
  if (skipped.length === 0 || !first || first.type !== 'text') return result;
  return {
    ...result,
    content: [{ type: 'text', text: redact(`${first.text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`, secrets) }]
  };
}

type ReadItemResult =
  | { readonly ok: true; readonly data: Record<string, unknown>; readonly resolvedPath: Record<string, unknown>; readonly skipped: readonly string[] }
  | { readonly ok: false; readonly notFound: boolean; readonly error: string };

async function readItemByOp(
  deps: EverydayToolDeps,
  getOp: McpOperationSummary,
  getSchema: Readonly<Record<string, unknown>>,
  parsed: ParsedFinishArgs,
  idCache: IdResolverCache
): Promise<ReadItemResult> {
  const rawInput: Record<string, unknown> = { project: parsed.project, item: parsed.item };
  if (parsed.workspace) rawInput.workspace = parsed.workspace;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await resolveOperationInput({
      client: deps.client,
      cache: idCache,
      operationId: getOp.operationId,
      method: getOp.method,
      pathTemplate: getOp.path,
      inputSchema: getSchema,
      rawInput,
      allowShortcuts: true,
      forceRefresh: attempt > 0
    });
    if (!resolved.ok) return { ok: false, notFound: false, error: resolved.error };
    const valError = validateSchema(getSchema, resolved.input);
    if (valError !== undefined) return { ok: false, notFound: false, error: valError };

    const pathParams = isPlainObject(resolved.input) && isPlainObject(resolved.input.path)
      ? resolved.input.path
      : undefined;
    const filled = fillPathTemplate(getOp.path, pathParams);
    if (!filled.ok) return { ok: false, notFound: false, error: filled.error };

    try {
      const response = await deps.client.request<unknown>({ method: getOp.method, path: filled.path });
      if (!isPlainObject(response.data)) {
        return { ok: false, notFound: false, error: 'Invalid item response from API.' };
      }
      return {
        ok: true,
        data: response.data,
        resolvedPath: pathParams ?? {},
        skipped: resolved.skippedWorkspaces
      };
    } catch (err) {
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && resolved.usedCachedId) {
        evictResolvedCacheEntries(idCache, deps.client.cacheScope, resolved);
        continue;
      }
      return {
        ok: false,
        notFound: err instanceof McpHttpError && err.status === 404,
        error: errMsg(err)
      };
    }
  }
  return { ok: false, notFound: false, error: 'Unexpected retry exit' };
}

async function finishFeature(
  deps: EverydayToolDeps,
  ops: readonly McpOperationSummary[],
  parsed: ParsedFinishArgs,
  read: Extract<ReadItemResult, { readonly ok: true }>
): Promise<CallToolResult> {
  const code = asNonEmpty(getOwn(read.data, 'code')) ?? formatItemCode(parsed.item);
  const status = asNonEmpty(getOwn(read.data, 'status'));
  if (status === 'done') {
    const text = parsed.detail === 'full' ? JSON.stringify(read.data) : `${code} is already done. Nothing changed.`;
    return appendSkipped({ content: [{ type: 'text', text: redact(text, deps.secrets) }] }, read.skipped, deps.secrets);
  }
  if (status === 'backlog') {
    return createToolError(`${code} is a backlog idea. Add it to the plan first before finishing it.`, deps.secrets);
  }
  const changeOp = ops.find((op) => op.operationId === 'changeFeatureStatus');
  if (!changeOp) {
    return createToolError('This MCP key cannot finish features (changeFeatureStatus unavailable).', deps.secrets);
  }
  const schemaRes = await resolveToolInputSchema(deps, changeOp);
  if (!schemaRes.ok) return createToolError(schemaRes.error, deps.secrets);

  const featureId = asNonEmpty(getOwn(read.data, 'id')) ?? asNonEmpty(getOwn(read.resolvedPath, 'featureId'));
  const pathParams: Record<string, unknown> = { ...read.resolvedPath, ...(featureId ? { featureId } : {}) };
  const body: Record<string, unknown> = { to: 'done', tracks: 'finish' };
  if (parsed.date) body.completionDate = parsed.date;
  const fullInput = { path: pathParams, body };
  const valError = validateSchema(schemaRes.schema, fullInput);
  if (valError !== undefined) return createToolError(valError, deps.secrets);
  const filled = fillPathTemplate(changeOp.path, pathParams);
  if (!filled.ok) return createToolError(filled.error, deps.secrets);

  try {
    const response = await deps.client.request<unknown>({ method: changeOp.method, path: filled.path, body });
    const result = createToolSuccess(response.data, response.status, deps.secrets, parsed.detail, changeOp.operationId, {
      method: changeOp.method,
      body
    });
    return appendSkipped(result, read.skipped, deps.secrets);
  } catch (err) {
    return createToolError(errMsg(err), deps.secrets);
  }
}

async function finishTask(
  deps: EverydayToolDeps,
  ops: readonly McpOperationSummary[],
  parsed: ParsedFinishArgs,
  read: Extract<ReadItemResult, { readonly ok: true }>
): Promise<CallToolResult> {
  const code = asNonEmpty(getOwn(read.data, 'code')) ?? formatItemCode(parsed.item);
  const status = asNonEmpty(getOwn(read.data, 'status'));
  if (status === 'done') {
    const text = parsed.detail === 'full' ? JSON.stringify(read.data) : `${code} is already done. Nothing changed.`;
    return appendSkipped({ content: [{ type: 'text', text: redact(text, deps.secrets) }] }, read.skipped, deps.secrets);
  }
  const completeOp = ops.find((op) => op.operationId === 'completeProjectTask');
  if (!completeOp) {
    return createToolError('This MCP key cannot finish tasks (completeProjectTask unavailable).', deps.secrets);
  }
  const schemaRes = await resolveToolInputSchema(deps, completeOp);
  if (!schemaRes.ok) return createToolError(schemaRes.error, deps.secrets);

  const taskId = asNonEmpty(getOwn(read.data, 'id')) ?? asNonEmpty(getOwn(read.resolvedPath, 'taskId'));
  const pathParams: Record<string, unknown> = { ...read.resolvedPath, ...(taskId ? { taskId } : {}) };
  const body: Record<string, unknown> = {};
  if (parsed.date) body.completionDate = parsed.date;
  if (parsed.group === true) body.finishGroupTasks = true;
  const fullInput = { path: pathParams, body };
  const valError = validateSchema(schemaRes.schema, fullInput);
  if (valError !== undefined) return createToolError(valError, deps.secrets);
  const filled = fillPathTemplate(completeOp.path, pathParams);
  if (!filled.ok) return createToolError(filled.error, deps.secrets);

  try {
    const response = await deps.client.request<unknown>({ method: completeOp.method, path: filled.path, body });
    const result = createToolSuccess(response.data, response.status, deps.secrets, parsed.detail, completeOp.operationId, {
      method: completeOp.method,
      body
    });
    return appendSkipped(result, read.skipped, deps.secrets);
  } catch (err) {
    if (err instanceof McpHttpError && err.status === 409 && err.code === 'group_has_open_tasks') {
      const openCount =
        err.problem && typeof (err.problem as Record<string, unknown>).openTaskCount === 'number'
          ? ((err.problem as Record<string, unknown>).openTaskCount as number)
          : undefined;
      if (openCount !== undefined) {
        const noun = openCount === 1 ? 'task is' : 'tasks are';
        return createToolError(
          `${openCount} ${noun} still open. Call finish again with group: true.`,
          deps.secrets
        );
      }
      return createToolError(`${errMsg(err)}\nCall finish again with group: true.`, deps.secrets);
    }
    return createToolError(errMsg(err), deps.secrets);
  }
}

export async function handleFinish(deps: EverydayToolDeps, args: unknown): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.', deps.secrets);
  }
  const parsedRes = parseFinishArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;
  const ops = cached.items;
  const idCache = deps.idCache ?? new IdResolverCache();

  const tryFeatureFirst = FEATURE_CODE_RE.test(parsed.item) || isUuid(parsed.item) || !TASK_CODE_RE.test(parsed.item);
  const canFallbackToTask = !FEATURE_CODE_RE.test(parsed.item) && tryFeatureFirst;

  if (tryFeatureFirst) {
    const getFeatureOp = ops.find((op) => op.operationId === 'getFeature');
    if (!getFeatureOp) {
      return createToolError('getFeature operation is unavailable.', deps.secrets);
    }
    const featSchema = await resolveToolInputSchema(deps, getFeatureOp);
    if (!featSchema.ok) return createToolError(featSchema.error, deps.secrets);
    const featRead = await readItemByOp(deps, getFeatureOp, featSchema.schema, parsed, idCache);
    if (featRead.ok) return finishFeature(deps, ops, parsed, featRead);
    if (!featRead.notFound || !canFallbackToTask) return createToolError(featRead.error, deps.secrets);
  }

  const getTaskOp = ops.find((op) => op.operationId === 'getProjectTask');
  if (!getTaskOp) {
    return createToolError('getProjectTask operation is unavailable.', deps.secrets);
  }
  const taskSchema = await resolveToolInputSchema(deps, getTaskOp);
  if (!taskSchema.ok) return createToolError(taskSchema.error, deps.secrets);
  const taskRead = await readItemByOp(deps, getTaskOp, taskSchema.schema, parsed, idCache);
  if (!taskRead.ok) return createToolError(taskRead.error, deps.secrets);
  return finishTask(deps, ops, parsed, taskRead);
}
