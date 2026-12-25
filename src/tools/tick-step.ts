// FR-4.6, FR-10.13, MC-AC32
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  formatStepList,
  formatTickStepShort,
  parseTaskSteps,
  resolveStepSelector,
  type ParsedTaskStep
} from '../format/task-steps.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import type { McpOperationSummary } from '../operations/list.js';
import { IdResolverCache } from '../resolve/cache.js';
import { formatItemCode, splitCombinedCode } from '../resolve/codes.js';
import { evictResolvedCacheEntries, resolveOperationInput } from '../resolve/resolver.js';
import {
  createToolError,
  extractDetail,
  fillPathTemplate,
  isPlainObject,
  validateSchema,
  type DetailLevel
} from './call.js';
import { resolveToolInputSchema, type EverydayToolDeps } from './everyday.js';

const ALLOWED_ARGS = new Set(['workspace', 'project', 'item', 'step', 'done', 'detail']);

export const TICK_STEP_TOOL: Tool = {
  name: 'tick_step',
  description: 'Tick or untick a step of a task.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string' },
      project: { type: 'string' },
      item: { type: 'string' },
      step: { type: 'string' },
      done: { type: 'boolean' },
      detail: { type: 'string', enum: ['short', 'full'] }
    },
    required: ['project', 'item', 'step']
  },
  annotations: { destructiveHint: false, openWorldHint: false }
};

interface ParsedTickStepArgs {
  readonly workspace: string | undefined;
  readonly project: string;
  readonly item: string;
  readonly step: string;
  readonly done: boolean;
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function parseTickStepArgs(
  rawArgs: unknown
): { readonly ok: true; readonly value: ParsedTickStepArgs } | { readonly ok: false; readonly error: string } {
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

  const step = asNonEmpty(getOwn(input, 'step'));
  if (!step) return { ok: false, error: 'Invalid input: step: must be a non-empty string' };

  const rawDone = getOwn(input, 'done');
  if (rawDone !== undefined && typeof rawDone !== 'boolean') {
    return { ok: false, error: 'Invalid input: done: must be a boolean' };
  }

  return {
    ok: true,
    value: { workspace, project, item, step, done: rawDone ?? true, detail: detailRes.detail }
  };
}

type ReadTaskResult =
  | {
      readonly ok: true;
      readonly data: Record<string, unknown>;
      readonly resolvedPath: Record<string, unknown>;
      readonly filledGetPath: string;
      readonly skipped: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

async function readTask(
  deps: EverydayToolDeps,
  getOp: McpOperationSummary,
  getSchema: Readonly<Record<string, unknown>>,
  parsed: ParsedTickStepArgs,
  idCache: IdResolverCache
): Promise<ReadTaskResult> {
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
    if (!resolved.ok) return resolved;
    const valError = validateSchema(getSchema, resolved.input);
    if (valError !== undefined) return { ok: false, error: valError };

    const pathParams =
      isPlainObject(resolved.input) && isPlainObject(resolved.input.path)
        ? resolved.input.path
        : undefined;
    const filled = fillPathTemplate(getOp.path, pathParams);
    if (!filled.ok) return filled;

    try {
      const response = await deps.client.request<unknown>({ method: getOp.method, path: filled.path });
      if (!isPlainObject(response.data)) {
        return { ok: false, error: 'Invalid task response from API.' };
      }
      return {
        ok: true,
        data: response.data,
        resolvedPath: pathParams ?? {},
        filledGetPath: filled.path,
        skipped: resolved.skippedWorkspaces
      };
    } catch (err) {
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && resolved.usedCachedId) {
        evictResolvedCacheEntries(idCache, deps.client.cacheScope, resolved);
        continue;
      }
      return { ok: false, error: errMsg(err) };
    }
  }
  return { ok: false, error: 'Unexpected retry exit' };
}

function buildSuccessResult(
  updatedData: unknown,
  fallbackCode: string,
  targetStep: ParsedTaskStep,
  parsed: ParsedTickStepArgs,
  skipped: readonly string[],
  secrets: readonly string[]
): CallToolResult {
  if (parsed.detail === 'full') {
    return { content: [{ type: 'text', text: redact(JSON.stringify(updatedData), secrets) }] };
  }
  const task = isPlainObject(updatedData) ? updatedData : {};
  const code = asNonEmpty(getOwn(task, 'code')) ?? fallbackCode;
  const notes = typeof getOwn(task, 'notes') === 'string' ? (getOwn(task, 'notes') as string) : '';
  const updatedSteps = parseTaskSteps(notes);
  const rawSteps = getOwn(task, 'steps');
  const summaryTotal = isPlainObject(rawSteps) && typeof getOwn(rawSteps, 'total') === 'number'
    ? (getOwn(rawSteps, 'total') as number)
    : updatedSteps.length;
  const summaryDone = isPlainObject(rawSteps) && typeof getOwn(rawSteps, 'done') === 'number'
    ? (getOwn(rawSteps, 'done') as number)
    : updatedSteps.filter((s) => s.checked).length;
  const nextOpen = updatedSteps.find((s) => !s.checked);
  const status = asNonEmpty(getOwn(task, 'status'));

  let text = formatTickStepShort({
    code,
    done: parsed.done,
    stepText: targetStep.text,
    total: summaryTotal,
    doneCount: summaryDone,
    nextStepText: nextOpen?.text,
    taskStatus: status
  });
  if (skipped.length > 0) {
    text = `${text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`;
  }
  return { content: [{ type: 'text', text: redact(text, secrets) }] };
}

export async function handleTickStep(deps: EverydayToolDeps, args: unknown): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.',
      deps.secrets
    );
  }
  const tickOp = cached.items.find((op) => op.operationId === 'tickTaskStep');
  const getOp = cached.items.find((op) => op.operationId === 'getProjectTask');
  if (!tickOp) return createToolError('tickTaskStep operation is unavailable.', deps.secrets);
  if (!getOp) return createToolError('getProjectTask operation is unavailable.', deps.secrets);

  const parsedRes = parseTickStepArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;

  const [getSchemaRes, tickSchemaRes] = await Promise.all([
    resolveToolInputSchema(deps, getOp),
    resolveToolInputSchema(deps, tickOp)
  ]);
  if (!getSchemaRes.ok) return createToolError(getSchemaRes.error, deps.secrets);
  if (!tickSchemaRes.ok) return createToolError(tickSchemaRes.error, deps.secrets);

  const initial = await readTask(deps, getOp, getSchemaRes.schema, parsed, deps.idCache ?? new IdResolverCache());
  if (!initial.ok) return createToolError(initial.error, deps.secrets);

  const code = asNonEmpty(getOwn(initial.data, 'code')) ?? formatItemCode(parsed.item);
  const initialNotes = typeof getOwn(initial.data, 'notes') === 'string'
    ? (getOwn(initial.data, 'notes') as string)
    : '';
  const initialSteps = parseTaskSteps(initialNotes);
  if (initialSteps.length === 0) {
    return createToolError(`${code} has no steps in its notes. Nothing was saved.`, deps.secrets);
  }

  const selection = resolveStepSelector(initialSteps, parsed.step);
  if (!selection.ok) {
    const header =
      selection.matchCount === 0
        ? `No step matching "${parsed.step}" in ${code}. Nothing was saved.`
        : `${selection.matchCount} steps match "${parsed.step}" in ${code} (expected 1). Nothing was saved.`;
    return createToolError(`${header}\nSteps:\n${formatStepList(initialSteps)}`, deps.secrets);
  }

  const taskId = asNonEmpty(getOwn(initial.data, 'id')) ?? asNonEmpty(getOwn(initial.resolvedPath, 'taskId'));
  const pathParams: Record<string, unknown> = { ...initial.resolvedPath, ...(taskId ? { taskId } : {}) };
  const filledTick = fillPathTemplate(tickOp.path, pathParams);
  if (!filledTick.ok) return createToolError(filledTick.error, deps.secrets);

  let targetStep = selection.step;
  const resolvedText = targetStep.text;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const body = { line: targetStep.line, lineText: targetStep.lineText, checked: parsed.done };
    const valError = validateSchema(tickSchemaRes.schema, { path: pathParams, body });
    if (valError !== undefined) return createToolError(valError, deps.secrets);

    try {
      const tickRes = await deps.client.request<unknown>({
        method: tickOp.method,
        path: filledTick.path,
        body
      });
      return buildSuccessResult(tickRes.data, code, targetStep, parsed, initial.skipped, deps.secrets);
    } catch (err) {
      const retryable =
        attempt === 0 && err instanceof McpHttpError && err.status === 409 && err.code === 'step_changed';
      if (!retryable) return createToolError(errMsg(err), deps.secrets);

      let freshData: unknown;
      try {
        freshData = (await deps.client.request<unknown>({ method: getOp.method, path: initial.filledGetPath })).data;
      } catch (rereadErr) {
        return createToolError(errMsg(rereadErr), deps.secrets);
      }
      const freshNotes = isPlainObject(freshData) && typeof getOwn(freshData, 'notes') === 'string'
        ? (getOwn(freshData, 'notes') as string)
        : '';
      const freshSteps = parseTaskSteps(freshNotes);
      const exactMatches = freshSteps.filter((s) => s.text === resolvedText);
      if (exactMatches.length !== 1 || !exactMatches[0]) {
        const listNote = freshSteps.length > 0
          ? `\nCurrent steps:\n${formatStepList(freshSteps)}`
          : ' No steps remain in notes.';
        return createToolError(
          `Steps in ${code} changed in between ("${resolvedText.trim()}" now appears ${exactMatches.length} times, expected 1). Nothing was saved.${listNote}`,
          deps.secrets
        );
      }
      targetStep = exactMatches[0];
    }
  }

  return createToolError('Unexpected retry exit', deps.secrets);
}
