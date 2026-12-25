// FR-4.6, FR-10.13, MC-AC32
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  formatFilteredUpNextShort,
  formatUpNextShort,
  UP_NEXT_PAGE_LIMIT
} from '../format/what-is-next-short.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import { IdResolverCache } from '../resolve/cache.js';
import { isUuid } from '../resolve/codes.js';
import { resolveProjectCode } from '../resolve/lookup.js';
import {
  createToolError,
  extractDetail,
  isPlainObject,
  validateSchema,
  type DetailLevel
} from './call.js';
import { resolveToolInputSchema, type EverydayToolDeps } from './everyday.js';

const ALLOWED_ARGS = new Set(['project', 'cursor', 'detail']);
const MAX_PROJECT_FILTER_PAGES = 5;

export const WHAT_IS_NEXT_TOOL: Tool = {
  name: 'what_is_next',
  description: 'Your next things to do, in order.',
  inputSchema: {
    type: 'object',
    properties: {
      project: { type: 'string' },
      cursor: { type: 'string' },
      detail: { type: 'string', enum: ['short', 'full'] }
    }
  },
  annotations: { readOnlyHint: true, openWorldHint: false }
};

interface ParsedWhatIsNextArgs {
  readonly project: string | undefined;
  readonly cursor: string | undefined;
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function getLocalTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === 'string' && tz.trim().length > 0) return tz.trim();
  } catch {
    // fallback below
  }
  return 'UTC';
}

function parseArgs(rawArgs: unknown): { ok: true; value: ParsedWhatIsNextArgs } | { ok: false; error: string } {
  const detailRes = extractDetail(rawArgs === undefined ? {} : rawArgs);
  if (!detailRes.ok) return detailRes;
  if (!isPlainObject(detailRes.input)) return { ok: false, error: 'Invalid input: expected an object.' };
  const input = detailRes.input;
  for (const key of Object.keys(input)) {
    if (!ALLOWED_ARGS.has(key)) return { ok: false, error: `Invalid input: ${key}: unexpected field` };
  }
  const rawProject = getOwn(input, 'project');
  let project: string | undefined;
  if (rawProject !== undefined) {
    project = asNonEmpty(rawProject);
    if (!project) return { ok: false, error: 'Invalid input: project: must be a non-empty string' };
  }
  const rawCursor = getOwn(input, 'cursor');
  let cursor: string | undefined;
  if (rawCursor !== undefined) {
    cursor = asNonEmpty(rawCursor);
    if (!cursor) return { ok: false, error: 'Invalid input: cursor: must be a non-empty string' };
  }
  return { ok: true, value: { project, cursor, detail: detailRes.detail } };
}

function matchesProject(item: Record<string, unknown>, projectId: string): boolean {
  const proj = getOwn(item, 'project');
  if (!isPlainObject(proj)) return false;
  const id = asNonEmpty(getOwn(proj, 'id'));
  return id !== undefined && id.toLowerCase() === projectId.toLowerCase();
}

function appendSkippedNote(text: string, skipped: readonly string[]): string {
  if (skipped.length === 0) return text;
  return `${text}\nNote: skipped workspace(s) with MCP disabled: ${skipped.join(', ')}.`;
}

export async function handleWhatIsNext(deps: EverydayToolDeps, args: unknown): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.',
      deps.secrets
    );
  }
  const op = cached.items.find((entry) => entry.operationId === 'getMyUpNext');
  if (!op) {
    return createToolError('getMyUpNext operation is unavailable.', deps.secrets);
  }

  const parsedRes = parseArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;

  const schemaRes = await resolveToolInputSchema(deps, op);
  if (!schemaRes.ok) return createToolError(schemaRes.error, deps.secrets);

  const timeZone = getLocalTimeZone();

  if (parsed.project === undefined) {
    const query: Record<string, unknown> = {
      timeZone,
      limit: UP_NEXT_PAGE_LIMIT,
      ...(parsed.cursor ? { cursor: parsed.cursor } : {})
    };
    const valError = validateSchema(schemaRes.schema, { query });
    if (valError !== undefined) return createToolError(valError, deps.secrets);

    try {
      const response = await deps.client.request<unknown>({ method: op.method, path: op.path, query });
      const text =
        parsed.detail === 'full'
          ? JSON.stringify(response.data)
          : formatUpNextShort(response.data, { hasCursor: parsed.cursor !== undefined });
      return { content: [{ type: 'text', text: redact(text, deps.secrets) }] };
    } catch (err) {
      return createToolError(errMsg(err), deps.secrets);
    }
  }

  const idCache = deps.idCache ?? new IdResolverCache();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let workspaceId: string | undefined;
    let projectId: string;
    let projectLabel: string;
    let skippedWorkspaces: readonly string[] = [];
    let fromCache = false;

    if (isUuid(parsed.project)) {
      projectId = parsed.project;
      projectLabel = parsed.project;
    } else {
      const resolved = await resolveProjectCode(
        deps.client,
        idCache,
        deps.client.cacheScope,
        parsed.project,
        undefined,
        attempt > 0
      );
      if (!resolved.ok) return createToolError(resolved.error, deps.secrets);
      workspaceId = resolved.value.workspaceId;
      projectId = resolved.value.projectId;
      projectLabel = resolved.value.code;
      skippedWorkspaces = resolved.value.skippedWorkspaces;
      fromCache = resolved.fromCache;
    }

    const matched: Record<string, unknown>[] = [];
    let cursor: string | undefined = parsed.cursor;
    let pagesRead = 0;
    let firstPayload: Record<string, unknown> | undefined;

    try {
      for (let page = 0; page < MAX_PROJECT_FILTER_PAGES; page += 1) {
        const query: Record<string, unknown> = {
          timeZone,
          limit: UP_NEXT_PAGE_LIMIT,
          ...(workspaceId ? { workspaceId } : {}),
          ...(cursor ? { cursor } : {})
        };
        const valError = validateSchema(schemaRes.schema, { query });
        if (valError !== undefined) return createToolError(valError, deps.secrets);

        const response = await deps.client.request<unknown>({ method: op.method, path: op.path, query });
        pagesRead += 1;
        const payload = isPlainObject(response.data) ? response.data : {};
        if (firstPayload === undefined) firstPayload = payload;
        const rawItems = Array.isArray(getOwn(payload, 'items'))
          ? (getOwn(payload, 'items') as unknown[]).filter(isPlainObject)
          : [];
        for (const item of rawItems) {
          if (matchesProject(item, projectId)) {
            matched.push(item);
          }
        }
        cursor = asNonEmpty(getOwn(payload, 'nextCursor'));
        if (!cursor || matched.length >= UP_NEXT_PAGE_LIMIT) {
          break;
        }
      }
    } catch (err) {
      if (attempt === 0 && err instanceof McpHttpError && err.status === 404 && fromCache) {
        idCache.evictProject(deps.client.cacheScope, parsed.project, projectId);
        continue;
      }
      return createToolError(errMsg(err), deps.secrets);
    }

    const text =
      parsed.detail === 'full'
        ? JSON.stringify({
            ...(firstPayload ?? {}),
            items: matched,
            nextCursor: cursor ?? null,
            pagesRead,
            allPagesRead: cursor === undefined
          })
        : appendSkippedNote(
            formatFilteredUpNextShort({
              items: matched,
              projectLabel,
              pagesRead,
              nextCursor: cursor,
              hasCursor: parsed.cursor !== undefined
            }),
            skippedWorkspaces
          );
    return { content: [{ type: 'text', text: redact(text, deps.secrets) }] };
  }

  return createToolError('Unexpected retry exit', deps.secrets);
}
