// FR-4.6, FR-10.8, MC-AC29
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { parseMarkdownHeadings } from '../format/spec-headings.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import type { McpOperationSummary } from '../operations/list.js';
import { IdResolverCache } from '../resolve/cache.js';
import { splitCombinedCode } from '../resolve/codes.js';
import { evictResolvedCacheEntries, resolveOperationInput } from '../resolve/resolver.js';
import {
  createToolError, extractDetail, fillPathTemplate, isPlainObject, validateSchema, type DetailLevel
} from './call.js';
import { resolveToolInputSchema, type EverydayToolDeps } from './everyday.js';

const EDITABLE_SPEC_PARTS = ['goal', 'criteria', 'requirements'] as const;
type EditableSpecPart = (typeof EDITABLE_SPEC_PARTS)[number];
const ALLOWED_ARGS = new Set(['workspace', 'project', 'item', 'part', 'old', 'new', 'detail']);

export const CHANGE_SPEC_PART_TOOL: Tool = {
  name: 'change_spec_part',
  description: 'Replace exact text in one spec part.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string' },
      project: { type: 'string' },
      item: { type: 'string' },
      part: { type: 'string', enum: [...EDITABLE_SPEC_PARTS] },
      old: { type: 'string' },
      new: { type: 'string' },
      detail: { type: 'string', enum: ['short', 'full'] }
    },
    required: ['project', 'item', 'part', 'old', 'new']
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
};

interface ParsedChangeArgs {
  readonly workspace: string | undefined;
  readonly project: string;
  readonly item: string;
  readonly part: EditableSpecPart;
  readonly oldText: string;
  readonly newText: string;
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const isEditablePart = (value: unknown): value is EditableSpecPart =>
  typeof value === 'string' && (EDITABLE_SPEC_PARTS as readonly string[]).includes(value);

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function parseChangeArgs(rawArgs: unknown): { ok: true; value: ParsedChangeArgs } | { ok: false; error: string } {
  const detailRes = extractDetail(rawArgs === undefined ? {} : rawArgs);
  if (!detailRes.ok) return detailRes;
  if (!isPlainObject(detailRes.input)) return { ok: false, error: 'Invalid input: expected an object.' };
  const input = detailRes.input;
  for (const key of Object.keys(input)) {
    if (!ALLOWED_ARGS.has(key)) return { ok: false, error: `Invalid input: ${key}: unexpected field` };
  }
  const rawPart = getOwn(input, 'part');
  if (!isEditablePart(rawPart)) {
    return { ok: false, error: `Invalid input: part: must be one of ${EDITABLE_SPEC_PARTS.join(', ')}` };
  }
  const rawOld = getOwn(input, 'old');
  if (typeof rawOld !== 'string' || rawOld.length === 0) {
    return { ok: false, error: 'Invalid input: old: must be a non-empty string' };
  }
  const rawNew = getOwn(input, 'new');
  if (typeof rawNew !== 'string') return { ok: false, error: 'Invalid input: new: must be a string' };

  const rawWorkspace = getOwn(input, 'workspace');
  let workspace: string | undefined;
  if (rawWorkspace !== undefined) {
    if (typeof rawWorkspace !== 'string' || rawWorkspace.trim().length === 0) {
      return { ok: false, error: 'Invalid input: workspace: must be a non-empty string' };
    }
    workspace = rawWorkspace.trim();
  }
  const rawProject = getOwn(input, 'project');
  const rawItem = getOwn(input, 'item');
  let project = typeof rawProject === 'string' && rawProject.trim().length > 0 ? rawProject.trim() : undefined;
  let item = typeof rawItem === 'string' && rawItem.trim().length > 0 ? rawItem.trim() : undefined;
  if (!project && item) {
    const split = splitCombinedCode(item);
    if (split) { project = split.project; item = split.item; }
  }
  if (!project) return { ok: false, error: 'Invalid input: project: missing required field' };
  if (!item) return { ok: false, error: 'Invalid input: item: missing required field' };
  return { ok: true, value: { workspace, project, item, part: rawPart, oldText: rawOld, newText: rawNew, detail: detailRes.detail } };
}

function findAllMatchIndexes(text: string, needle: string): number[] {
  const indexes: number[] = [];
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx === -1) break;
    indexes.push(idx);
    from = idx + 1;
  }
  return indexes;
}

function describeMatchHeadings(text: string, matchIndexes: readonly number[]): string {
  const headings = parseMarkdownHeadings(text);
  if (headings.length === 0) return 'No headings found in this part.';
  const labels = matchIndexes.map((idx, pos) => {
    let matched: (typeof headings)[number] | undefined;
    for (const h of headings) {
      if (h.start <= idx && idx < h.end) matched = h;
    }
    if (!matched) return `${pos + 1}. (before first heading)`;
    const dup = matched.totalWithSameTitle > 1 ? ` #${matched.occurrence}` : '';
    return `${pos + 1}. ${'#'.repeat(matched.level)} ${matched.title}${dup}`;
  });
  return `Headings:\n${labels.join('\n')}`;
}

function extractPartSnapshot(
  specData: unknown,
  part: EditableSpecPart
): { ok: true; text: string; version: number } | { ok: false; error: string } {
  if (!isPlainObject(specData)) return { ok: false, error: 'Invalid spec response from API.' };
  const text = getOwn(specData, part);
  const versions = getOwn(specData, 'versions');
  const version = isPlainObject(versions) ? getOwn(versions, part) : undefined;
  if (typeof text !== 'string' || typeof version !== 'number') {
    return { ok: false, error: `Spec response is missing "${part}" text or version.` };
  }
  return { ok: true, text, version };
}

function formatSuccessMessage(
  part: EditableSpecPart,
  putData: unknown,
  beforeLen: number,
  afterLen: number,
  detail: DetailLevel,
  skipped: readonly string[],
  secrets: readonly string[]
): CallToolResult {
  let text: string;
  if (detail === 'full') {
    text = JSON.stringify(putData);
  } else {
    const versions = isPlainObject(putData) ? getOwn(putData, 'versions') : undefined;
    const savedVer = isPlainObject(versions) ? getOwn(versions, part) : undefined;
    const verLabel = typeof savedVer === 'number' ? `v${savedVer}, ` : '';
    text = `${part} updated (${verLabel}${beforeLen} -> ${afterLen} chars).`;
  }
  if (skipped.length > 0) text = `${text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`;
  return { content: [{ type: 'text', text: redact(text, secrets) }] };
}

async function resolveAndReadSpec(
  deps: EverydayToolDeps,
  getOp: McpOperationSummary,
  getSchema: Readonly<Record<string, unknown>>,
  parsed: ParsedChangeArgs,
  idCache: IdResolverCache
): Promise<
  | { ok: true; specData: unknown; resolvedPath: Record<string, unknown>; filledPath: string; skipped: readonly string[] }
  | { ok: false; error: string }
> {
  const rawGetInput: Record<string, unknown> = { project: parsed.project, item: parsed.item };
  if (parsed.workspace) rawGetInput.workspace = parsed.workspace;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await resolveOperationInput({
      client: deps.client, cache: idCache, operationId: getOp.operationId, method: getOp.method,
      pathTemplate: getOp.path, inputSchema: getSchema, rawInput: rawGetInput,
      allowShortcuts: true, forceRefresh: attempt > 0
    });
    if (!resolved.ok) return resolved;
    const valError = validateSchema(getSchema, resolved.input);
    if (valError !== undefined) return { ok: false, error: valError };

    const pathParams = isPlainObject(resolved.input) && isPlainObject(resolved.input.path) ? resolved.input.path : undefined;
    const filled = fillPathTemplate(getOp.path, pathParams);
    if (!filled.ok) return filled;
    try {
      const response = await deps.client.request<unknown>({ method: getOp.method, path: filled.path });
      return { ok: true, specData: response.data, resolvedPath: pathParams ?? {}, filledPath: filled.path, skipped: resolved.skippedWorkspaces };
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

export async function handleChangeSpecPart(deps: EverydayToolDeps, args: unknown): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.', deps.secrets);
  }
  const getOp = cached.items.find((op) => op.operationId === 'getFeatureSpec');
  const putOp = cached.items.find((op) => op.operationId === 'updateFeatureSpec');
  if (!putOp) return createToolError('This MCP key cannot edit feature specs (updateFeatureSpec unavailable).', deps.secrets);
  if (!getOp) return createToolError('getFeatureSpec operation is unavailable.', deps.secrets);

  const parsedRes = parseChangeArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;

  const [getSchemaRes, putSchemaRes] = await Promise.all([
    resolveToolInputSchema(deps, getOp),
    resolveToolInputSchema(deps, putOp)
  ]);
  if (!getSchemaRes.ok) return createToolError(getSchemaRes.error, deps.secrets);
  if (!putSchemaRes.ok) return createToolError(putSchemaRes.error, deps.secrets);

  const initial = await resolveAndReadSpec(deps, getOp, getSchemaRes.schema, parsed, deps.idCache ?? new IdResolverCache());
  if (!initial.ok) return createToolError(initial.error, deps.secrets);

  let currentData: unknown = initial.specData;
  for (let putAttempt = 0; putAttempt < 2; putAttempt += 1) {
    const snap = extractPartSnapshot(currentData, parsed.part);
    if (!snap.ok) return createToolError(snap.error, deps.secrets);

    const indexes = findAllMatchIndexes(snap.text, parsed.oldText);
    if (indexes.length !== 1) {
      const headingNote = indexes.length > 1 ? `\n${describeMatchHeadings(snap.text, indexes)}` : '';
      const prefix =
        putAttempt === 0
          ? `Found ${indexes.length} occurrences of old text in ${parsed.part} (expected 1). Nothing was saved.`
          : `Someone changed ${parsed.part} in between. After re-reading, found ${indexes.length} occurrences of old text (expected 1). Nothing was saved.`;
      return createToolError(`${prefix}${headingNote}`, deps.secrets);
    }

    const matchIndex = indexes[0] as number;
    const updatedText = snap.text.slice(0, matchIndex) + parsed.newText + snap.text.slice(matchIndex + parsed.oldText.length);
    const putInput: Record<string, unknown> = {
      path: initial.resolvedPath,
      body: { [parsed.part]: { text: updatedText, version: snap.version } }
    };
    const putValError = validateSchema(putSchemaRes.schema, putInput);
    if (putValError !== undefined) return createToolError(putValError, deps.secrets);

    try {
      const putRes = await deps.client.request<unknown>({ method: putOp.method, path: initial.filledPath, body: putInput.body });
      return formatSuccessMessage(parsed.part, putRes.data, snap.text.length, updatedText.length, parsed.detail, initial.skipped, deps.secrets);
    } catch (err) {
      const retryable = putAttempt === 0 && err instanceof McpHttpError && err.status === 409 && err.code === 'spec_changed';
      if (!retryable) return createToolError(errMsg(err), deps.secrets);
      try {
        currentData = (await deps.client.request<unknown>({ method: getOp.method, path: initial.filledPath })).data;
      } catch (rereadErr) {
        return createToolError(errMsg(rereadErr), deps.secrets);
      }
    }
  }
  return createToolError('Unexpected retry exit', deps.secrets);
}
