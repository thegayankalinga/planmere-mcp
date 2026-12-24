// FR-4.6, FR-10.10, MC-AC32
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import { IdResolverCache } from '../resolve/cache.js';
import { formatItemCode, isUuid, splitCombinedCode } from '../resolve/codes.js';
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

const MAX_ACTIVITY_LINES = 50;
const DAY_MS = 86_400_000;
const ALLOWED_ARGS = new Set(['workspace', 'project', 'since', 'item', 'cursor', 'detail']);
const isNonNegativeNumberText = (value: string): boolean => {
  const parts = value.split('.');
  if (parts.length > 2) return false;
  return parts.every((part) => part.length > 0 && /^\d+$/.test(part));
};
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PASSTHROUGH_403_CODES = new Set([
  'mcp_disabled_for_workspace',
  'mcp_key_too_old',
  'mcp_access_required',
  'mcp_operation_blocked'
]);

export const WHAT_CHANGED_TOOL: Tool = {
  name: 'what_changed',
  description: 'List recent changes in a project.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string' },
      project: { type: 'string' },
      since: { type: ['string', 'number'] },
      item: { type: 'string' },
      cursor: { type: 'string' },
      detail: { type: 'string', enum: ['short', 'full'] }
    },
    required: ['project']
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
};

interface ParsedWhatChangedArgs {
  readonly workspace: string | undefined;
  readonly project: string;
  readonly fromIso: string;
  readonly item: string | undefined;
  readonly cursor: string | undefined;
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function sanitizeCell(raw: string): string {
  return raw.replace(/\s*(?:\||\r?\n|\r)\s*/g, ' ').trim();
}

function asCell(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return sanitizeCell(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function parseSinceToIso(rawSince: unknown): { ok: true; iso: string } | { ok: false; error: string } {
  if (rawSince === undefined) {
    return { ok: true, iso: new Date(Date.now() - DAY_MS).toISOString() };
  }
  if (typeof rawSince === 'number') {
    if (!Number.isFinite(rawSince) || rawSince < 0) {
      return { ok: false, error: 'Invalid input: since: must be a non-negative number of days or a date' };
    }
    return { ok: true, iso: new Date(Date.now() - rawSince * DAY_MS).toISOString() };
  }
  if (typeof rawSince !== 'string' || rawSince.trim().length === 0) {
    return { ok: false, error: 'Invalid input: since: must be a date (YYYY-MM-DD or ISO timestamp) or number of days' };
  }
  const trimmed = rawSince.trim();
  if (isNonNegativeNumberText(trimmed)) {
    const days = Number(trimmed);
    if (!Number.isFinite(days) || days < 0) {
      return { ok: false, error: 'Invalid input: since: must be a non-negative number of days or a date' };
    }
    return { ok: true, iso: new Date(Date.now() - days * DAY_MS).toISOString() };
  }
  const dateMatch = DATE_ONLY_RE.exec(trimmed);
  if (dateMatch) {
    const iso = `${trimmed}T00:00:00Z`;
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== trimmed) {
      return { ok: false, error: 'Invalid input: since: invalid calendar date' };
    }
    return { ok: true, iso };
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    return { ok: false, error: 'Invalid input: since: must be a date (YYYY-MM-DD or ISO timestamp) or number of days' };
  }
  return { ok: true, iso: new Date(parsedMs).toISOString() };
}

function parseArgs(rawArgs: unknown): { ok: true; value: ParsedWhatChangedArgs } | { ok: false; error: string } {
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

  const rawCursor = getOwn(input, 'cursor');
  let cursor: string | undefined;
  if (rawCursor !== undefined) {
    cursor = asNonEmpty(rawCursor);
    if (!cursor) return { ok: false, error: 'Invalid input: cursor: must be a non-empty string' };
  }

  const rawItem = getOwn(input, 'item');
  let item: string | undefined;
  if (rawItem !== undefined) {
    item = asNonEmpty(rawItem);
    if (!item) return { ok: false, error: 'Invalid input: item: must be a non-empty string' };
  }

  let project = asNonEmpty(getOwn(input, 'project'));
  if (!project && item) {
    const split = splitCombinedCode(item);
    if (split) {
      project = split.project;
      item = split.item;
    }
  }
  if (!project) return { ok: false, error: 'Invalid input: project: missing required field' };

  const sinceRes = parseSinceToIso(getOwn(input, 'since'));
  if (!sinceRes.ok) return sinceRes;

  return { ok: true, value: { workspace, project, fromIso: sinceRes.iso, item, cursor, detail: detailRes.detail } };
}

function formatWho(entry: Record<string, unknown>): string {
  const actor = getOwn(entry, 'actor');
  const actorName = isPlainObject(actor) ? asCell(getOwn(actor, 'displayName')) : '';
  const via = getOwn(entry, 'via');
  const isMcp = isPlainObject(via) && getOwn(via, 'kind') === 'mcp';
  const keyName = isMcp ? asCell(getOwn(via, 'keyName')) : '';
  if (isMcp && keyName) {
    return actorName ? `${actorName} (via MCP: ${keyName})` : `via MCP: ${keyName}`;
  }
  if (actorName) return actorName;
  return asCell(getOwn(entry, 'cause')) || '-';
}

function formatEntryWhat(entry: Record<string, unknown>): string {
  const changes = getOwn(entry, 'changes');
  if (Array.isArray(changes) && changes.length > 0) {
    const parts: string[] = [];
    for (const raw of changes) {
      if (!isPlainObject(raw)) continue;
      const field = asCell(getOwn(raw, 'field')) || '-';
      const oldVal = asCell(getOwn(raw, 'oldValue')) || '-';
      const newVal = asCell(getOwn(raw, 'newValue')) || '-';
      parts.push(`${field} | ${oldVal} -> ${newVal}`);
    }
    if (parts.length > 0) return parts.join('; ');
  }
  const causeText = asCell(getOwn(entry, 'causeText'));
  const entryKind = asCell(getOwn(entry, 'entryKind')) || 'change';
  const person = getOwn(entry, 'person');
  const personName = isPlainObject(person) ? asCell(getOwn(person, 'name')) : '';
  if (personName) return `${entryKind} | ${personName}`;
  return causeText ? `${entryKind} | ${causeText}` : entryKind;
}

function formatActivityShort(data: unknown): string {
  if (!isPlainObject(data) || !Array.isArray(getOwn(data, 'items'))) {
    return JSON.stringify(data);
  }
  const rawItems = (getOwn(data, 'items') as unknown[]).filter(isPlainObject);
  const nextCursor = asNonEmpty(getOwn(data, 'nextCursor'));
  if (rawItems.length === 0) return '0 changes';

  const sorted = [...rawItems].sort((a, b) => {
    const ta = Date.parse(asCell(getOwn(a, 'occurredAt')));
    const tb = Date.parse(asCell(getOwn(b, 'occurredAt')));
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });

  const shown = sorted.slice(0, MAX_ACTIVITY_LINES);
  const remaining = sorted.length - shown.length;
  const lines = shown.map((entry) => {
    const time = asCell(getOwn(entry, 'occurredAt')) || '-';
    const who = formatWho(entry);
    const item = getOwn(entry, 'item');
    const code = isPlainObject(item)
      ? asCell(getOwn(item, 'code')) || asCell(getOwn(item, 'name')) || '-'
      : '-';
    return `${time} | ${who} | ${code} | ${formatEntryWhat(entry)}`;
  });

  if (remaining > 0 && nextCursor) {
    lines.push(`${remaining} more in this page, plus more pages. Call what_changed with cursor "${nextCursor}" to continue, or narrow with since/item.`);
  } else if (remaining > 0) {
    lines.push(`${remaining} more. Narrow with since or item, or use detail: "full".`);
  } else if (nextCursor) {
    lines.push(`More entries available. Call what_changed with cursor "${nextCursor}" to continue.`);
  }
  return lines.join('\n');
}

export async function handleWhatChanged(deps: EverydayToolDeps, args: unknown): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.', deps.secrets);
  }
  const op = cached.items.find((entry) => entry.operationId === 'listProjectActivity');
  if (!op) {
    return createToolError('listProjectActivity operation is unavailable.', deps.secrets);
  }
  const parsedRes = parseArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;

  const schemaRes = await resolveToolInputSchema(deps, op);
  if (!schemaRes.ok) return createToolError(schemaRes.error, deps.secrets);

  const query: Record<string, unknown> = { from: parsed.fromIso, limit: MAX_ACTIVITY_LINES };
  if (parsed.item) {
    if (isUuid(parsed.item)) query.itemId = parsed.item;
    else query.itemCode = formatItemCode(parsed.item);
  }
  if (parsed.cursor) query.cursor = parsed.cursor;

  const rawInput: Record<string, unknown> = { project: parsed.project, query };
  if (parsed.workspace) rawInput.workspace = parsed.workspace;
  const idCache = deps.idCache ?? new IdResolverCache();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await resolveOperationInput({
      client: deps.client,
      cache: idCache,
      operationId: op.operationId,
      method: op.method,
      pathTemplate: op.path,
      inputSchema: schemaRes.schema,
      rawInput,
      allowShortcuts: true,
      forceRefresh: attempt > 0
    });
    if (!resolved.ok) return createToolError(resolved.error, deps.secrets);
    const valError = validateSchema(schemaRes.schema, resolved.input);
    if (valError !== undefined) return createToolError(valError, deps.secrets);

    const inputRec = isPlainObject(resolved.input) ? resolved.input : {};
    const pathParams = isPlainObject(inputRec.path) ? inputRec.path : undefined;
    const filled = fillPathTemplate(op.path, pathParams);
    if (!filled.ok) return createToolError(filled.error, deps.secrets);

    try {
      const response = await deps.client.request<unknown>({ method: op.method, path: filled.path, query });
      let text = parsed.detail === 'full' ? JSON.stringify(response.data) : formatActivityShort(response.data);
      if (resolved.skippedWorkspaces.length > 0) {
        text = `${text}\nNote: skipped workspace(s) with MCP disabled: ${resolved.skippedWorkspaces.join(', ')}.`;
      }
      return { content: [{ type: 'text', text: redact(text, deps.secrets) }] };
    } catch (err) {
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && resolved.usedCachedId) {
        evictResolvedCacheEntries(idCache, deps.client.cacheScope, resolved);
        continue;
      }
      if (err instanceof McpHttpError && err.status === 403 && !PASSTHROUGH_403_CODES.has(err.code ?? '')) {
        return createToolError(
          'Viewers cannot read the project activity log; ask a project editor, manager, or workspace admin.',
          deps.secrets
        );
      }
      return createToolError(errMsg(err), deps.secrets);
    }
  }
  return createToolError('Unexpected retry exit', deps.secrets);
}
