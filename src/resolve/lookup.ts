// FR-10.6, MC-AC28
import type { McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import type { CachedProject, IdResolverCache, ResolvableItemKind } from './cache.js';
import { formatItemCode, isUuid, normalizeCodeKey } from './codes.js';

export const DIRECT_CODE_OPERATIONS = new Set(['getFeature', 'getProjectTask']);
const MAX_PROJECT_PAGES = 10;

interface WorkspaceItem {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
}

interface ProjectListItem {
  readonly id: string;
  readonly code: string;
  readonly name?: string;
  readonly archived?: boolean;
}

interface ProjectLookupMatch {
  readonly workspace: WorkspaceItem;
  readonly project: ProjectListItem;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseWorkspaces(data: unknown): WorkspaceItem[] {
  if (!isPlainRecord(data) || !Array.isArray(data.items)) {
    return [];
  }
  const result: WorkspaceItem[] = [];
  for (const raw of data.items) {
    if (!isPlainRecord(raw)) continue;
    const id = asNonEmptyString(raw.id);
    const name = asNonEmptyString(raw.name);
    if (!id || !name) continue;
    const status = asNonEmptyString(raw.status);
    if (status && status !== 'active') continue;
    result.push({ id, name, ...(status ? { status } : {}) });
  }
  return result;
}

function parseProjects(data: unknown): { items: ProjectListItem[]; nextCursor: string | undefined } {
  if (!isPlainRecord(data) || !Array.isArray(data.items)) {
    return { items: [], nextCursor: undefined };
  }
  const items: ProjectListItem[] = [];
  for (const raw of data.items) {
    if (!isPlainRecord(raw)) continue;
    const id = asNonEmptyString(raw.id);
    const code = asNonEmptyString(raw.code);
    if (!id || !code) continue;
    items.push({
      id,
      code,
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(typeof raw.archived === 'boolean' ? { archived: raw.archived } : {})
    });
  }
  return { items, nextCursor: asNonEmptyString(data.nextCursor) };
}

async function fetchWorkspaceProjects(
  client: McpHttpClient,
  workspaceId: string,
  searchCode: string,
  archived: boolean
): Promise<ProjectListItem[]> {
  const matches: ProjectListItem[] = [];
  const targetKey = normalizeCodeKey(searchCode);
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PROJECT_PAGES; page += 1) {
    const query: Record<string, unknown> = {
      archived,
      q: searchCode.trim(),
      limit: 200,
      ...(cursor ? { cursor } : {})
    };
    const resp = await client.request<unknown>({
      method: 'GET',
      path: `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`,
      query
    });
    const parsed = parseProjects(resp.data);
    for (const item of parsed.items) {
      if (normalizeCodeKey(item.code) === targetKey) {
        matches.push(item);
      }
    }
    if (!parsed.nextCursor) {
      break;
    }
    cursor = parsed.nextCursor;
  }

  return matches;
}

async function scanWorkspaces(
  client: McpHttpClient,
  candidates: readonly WorkspaceItem[],
  projectCode: string,
  archived: boolean,
  allowSkip403: boolean,
  skippedWorkspaces: string[],
  skippedIds: Set<string>
): Promise<ProjectLookupMatch[]> {
  const matches: ProjectLookupMatch[] = [];
  for (const ws of candidates) {
    if (skippedIds.has(ws.id)) continue;
    try {
      const items = await fetchWorkspaceProjects(client, ws.id, projectCode, archived);
      for (const project of items) {
        matches.push({ workspace: ws, project });
      }
    } catch (err) {
      if (allowSkip403 && err instanceof McpHttpError && err.status === 403) {
        skippedWorkspaces.push(ws.name);
        skippedIds.add(ws.id);
        continue;
      }
      throw err;
    }
  }
  return matches;
}

export async function resolveProjectCode(
  client: McpHttpClient,
  cache: IdResolverCache,
  scope: string,
  projectCode: string,
  workspaceHint: string | undefined,
  forceRefresh: boolean
): Promise<
  | { readonly ok: true; readonly value: CachedProject; readonly fromCache: boolean }
  | { readonly ok: false; readonly error: string }
> {
  if (!forceRefresh) {
    const cached = cache.getProject(scope, projectCode, workspaceHint);
    if (cached) {
      return { ok: true, value: cached, fromCache: true };
    }
  }

  const wsResp = await client.request<unknown>({ method: 'GET', path: '/v1/me/workspaces' });
  const allWorkspaces = parseWorkspaces(wsResp.data);
  let candidates = allWorkspaces;
  if (workspaceHint) {
    const hintLower = workspaceHint.trim().toLowerCase();
    candidates = allWorkspaces.filter(
      (ws) => ws.id.toLowerCase() === hintLower || ws.name.trim().toLowerCase() === hintLower
    );
    if (candidates.length === 0) {
      const available = allWorkspaces.map((ws) => ws.name).join(', ');
      return {
        ok: false,
        error: `Workspace "${workspaceHint}" not found.${available ? ` Available: ${available}.` : ''}`
      };
    }
  }

  const skippedWorkspaces: string[] = [];
  const skippedIds = new Set<string>();
  const allowSkip403 = workspaceHint === undefined;

  let matches = await scanWorkspaces(
    client, candidates, projectCode, false, allowSkip403, skippedWorkspaces, skippedIds
  );
  if (matches.length === 0) {
    matches = await scanWorkspaces(
      client, candidates, projectCode, true, allowSkip403, skippedWorkspaces, skippedIds
    );
  }

  if (matches.length === 0) {
    const skipNote = skippedWorkspaces.length > 0
      ? ` Skipped workspace(s) with MCP disabled: ${skippedWorkspaces.join(', ')}.`
      : '';
    return { ok: false, error: `Project "${projectCode}" not found.${skipNote}` };
  }

  if (matches.length > 1) {
    const names = matches.map((m) => `${m.workspace.name} (${m.workspace.id})`).join(', ');
    return {
      ok: false,
      error: `Project code "${projectCode}" exists in multiple workspaces: ${names}. Pass workspace (name or ID) to choose one.`
    };
  }

  const found = matches[0]!;
  const entry: CachedProject = {
    workspaceId: found.workspace.id,
    workspaceName: found.workspace.name,
    projectId: found.project.id,
    code: found.project.code,
    skippedWorkspaces
  };
  cache.setProject(scope, projectCode, entry, workspaceHint);
  return { ok: true, value: entry, fromCache: false };
}

export async function resolveWorkspaceOnly(
  client: McpHttpClient,
  workspaceHint: string
): Promise<
  | { readonly ok: true; readonly workspaceId: string }
  | { readonly ok: false; readonly error: string }
> {
  if (isUuid(workspaceHint)) {
    return { ok: true, workspaceId: workspaceHint.trim() };
  }
  const wsResp = await client.request<unknown>({ method: 'GET', path: '/v1/me/workspaces' });
  const allWorkspaces = parseWorkspaces(wsResp.data);
  const hintLower = workspaceHint.trim().toLowerCase();
  const match = allWorkspaces.find(
    (ws) => ws.id.toLowerCase() === hintLower || ws.name.trim().toLowerCase() === hintLower
  );
  if (!match) {
    return { ok: false, error: `Workspace "${workspaceHint}" not found.` };
  }
  return { ok: true, workspaceId: match.id };
}

export async function resolveItemCode(
  client: McpHttpClient,
  cache: IdResolverCache,
  scope: string,
  operationId: string,
  workspaceId: string,
  projectId: string,
  kind: ResolvableItemKind,
  rawItem: string,
  forceRefresh: boolean
): Promise<
  | { readonly ok: true; readonly value: string; readonly fromCache: boolean }
  | { readonly ok: false; readonly error: string }
> {
  if (isUuid(rawItem)) {
    return { ok: true, value: rawItem.trim(), fromCache: false };
  }
  const formatted = formatItemCode(rawItem);
  if (DIRECT_CODE_OPERATIONS.has(operationId)) {
    return { ok: true, value: formatted, fromCache: false };
  }
  if (!forceRefresh) {
    const cached = cache.getItem(scope, workspaceId, projectId, kind, rawItem);
    if (cached) {
      return { ok: true, value: cached, fromCache: true };
    }
  }
  const segment = kind === 'feature' ? 'features' : 'tasks';
  const resp = await client.request<unknown>({
    method: 'GET',
    path: `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/${segment}/${encodeURIComponent(formatted)}`
  });
  const id = isPlainRecord(resp.data) ? asNonEmptyString(resp.data.id) : undefined;
  if (!id) {
    return { ok: false, error: `Could not resolve ID for ${kind} "${formatted}".` };
  }
  cache.setItem(scope, workspaceId, projectId, kind, rawItem, id);
  return { ok: true, value: id, fromCache: false };
}
