// FR-10.6, MC-AC28
import type { McpHttpClient } from '../http/client.js';
import type { IdResolverCache, ResolvableItemKind } from './cache.js';
import { formatItemCode, generateUuidV7, isUuid, splitCombinedCode } from './codes.js';
import {
  DIRECT_CODE_OPERATIONS,
  asNonEmptyString,
  isPlainRecord,
  resolveItemCode,
  resolveProjectCode,
  resolveWorkspaceOnly
} from './lookup.js';
import { liftTopLevelPathArgs } from './path-args.js';

export interface OperationPathMeta {
  readonly hasWorkspaceId: boolean;
  readonly hasProjectId: boolean;
  readonly itemParam: 'featureId' | 'taskId' | undefined;
  readonly itemKind: ResolvableItemKind | undefined;
}

export interface ResolvedInputResult {
  readonly ok: true;
  readonly input: unknown;
  readonly usedCachedId: boolean;
  readonly cachedProjectCode: string | undefined;
  readonly cachedProjectId: string | undefined;
  readonly cachedItem: {
    readonly workspaceId: string;
    readonly projectId: string;
    readonly kind: ResolvableItemKind;
    readonly code: string;
  } | undefined;
  readonly skippedWorkspaces: readonly string[];
  readonly createId: string | undefined;
}

export type ResolveResult = ResolvedInputResult | { readonly ok: false; readonly error: string };

export function getOperationPathMeta(pathTemplate: string): OperationPathMeta {
  const hasWorkspaceId = pathTemplate.includes('{id}') && pathTemplate.includes('/workspaces/{id}');
  const hasProjectId = pathTemplate.includes('{projectId}');
  const hasFeatureId = pathTemplate.includes('{featureId}');
  const hasTaskId = pathTemplate.includes('{taskId}');
  const itemParam = hasFeatureId ? 'featureId' : hasTaskId ? 'taskId' : undefined;
  const itemKind: ResolvableItemKind | undefined =
    itemParam === 'featureId' ? 'feature' : itemParam === 'taskId' ? 'task' : undefined;
  return { hasWorkspaceId, hasProjectId, itemParam, itemKind };
}

export function needsGeneratedBodyId(
  method: string,
  inputSchema: Readonly<Record<string, unknown>>
): boolean {
  if (method.toUpperCase() !== 'POST') {
    return false;
  }
  const props = isPlainRecord(inputSchema.properties) ? inputSchema.properties : undefined;
  const body = props && isPlainRecord(props.body) ? props.body : undefined;
  if (!body) {
    return false;
  }
  const required = Array.isArray(body.required) ? body.required : [];
  const bodyProps = isPlainRecord(body.properties) ? body.properties : undefined;
  return required.includes('id') && bodyProps !== undefined && 'id' in bodyProps;
}

export interface ResolveCallOptions {
  readonly client: McpHttpClient;
  readonly cache: IdResolverCache;
  readonly operationId: string;
  readonly method: string;
  readonly pathTemplate: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly rawInput: unknown;
  readonly allowShortcuts: boolean;
  readonly forceRefresh?: boolean;
}

export function evictResolvedCacheEntries(
  cache: IdResolverCache,
  scope: string,
  resolved: ResolvedInputResult
): void {
  if (resolved.cachedProjectCode) {
    cache.evictProject(scope, resolved.cachedProjectCode, resolved.cachedProjectId);
  }
  if (resolved.cachedItem) {
    cache.evictItem(
      scope,
      resolved.cachedItem.workspaceId,
      resolved.cachedItem.projectId,
      resolved.cachedItem.kind,
      resolved.cachedItem.code
    );
  }
}

export async function resolveOperationInput(options: ResolveCallOptions): Promise<ResolveResult> {
  const { client, cache, operationId, method, pathTemplate, inputSchema, allowShortcuts } = options;
  const forceRefresh = options.forceRefresh === true;
  const scope = client.cacheScope;
  const meta = getOperationPathMeta(pathTemplate);

  if (!isPlainRecord(options.rawInput)) {
    return {
      ok: true,
      input: options.rawInput,
      usedCachedId: false,
      cachedProjectCode: undefined,
      cachedProjectId: undefined,
      cachedItem: undefined,
      skippedWorkspaces: [],
      createId: undefined
    };
  }

  const nextInput: Record<string, unknown> = {};
  let workspaceArg: string | undefined;
  let projectArg: string | undefined;
  let itemArg: string | undefined;

  for (const [key, value] of Object.entries(options.rawInput)) {
    if (key === 'workspace' && meta.hasWorkspaceId && typeof value === 'string') {
      workspaceArg = asNonEmptyString(value);
      continue;
    }
    if (allowShortcuts && key === 'project' && meta.hasProjectId && typeof value === 'string') {
      projectArg = asNonEmptyString(value);
      continue;
    }
    if (allowShortcuts && key === 'item' && meta.itemParam && typeof value === 'string') {
      itemArg = asNonEmptyString(value);
      continue;
    }
    nextInput[key] = value;
  }

  if (meta.itemParam) {
    if (!projectArg && itemArg) {
      const split = splitCombinedCode(itemArg);
      if (split) {
        projectArg = split.project;
        itemArg = split.item;
      }
    } else if (projectArg && !itemArg) {
      const split = splitCombinedCode(projectArg);
      if (split) {
        projectArg = split.project;
        itemArg = split.item;
      }
    }
  }

  const existingPath = isPlainRecord(nextInput.path) ? { ...nextInput.path } : {};
  let pathChanged = false;
  if (allowShortcuts) {
    const lifted = liftTopLevelPathArgs(nextInput, existingPath, inputSchema);
    if (!lifted.ok) return lifted;
    if (lifted.changed) pathChanged = true;
  }
  const workspaceHint = workspaceArg ?? asNonEmptyString(existingPath.id);
  const projectInput = projectArg ?? (meta.hasProjectId ? asNonEmptyString(existingPath.projectId) : undefined);
  const itemInput = itemArg ?? (meta.itemParam ? asNonEmptyString(existingPath[meta.itemParam]) : undefined);

  let usedCachedId = false;
  let cachedProjectCode: string | undefined;
  let cachedProjectId: string | undefined;
  let cachedItem: ResolvedInputResult['cachedItem'];
  let skippedWorkspaces: readonly string[] = [];

  try {
    const rawPathId = asNonEmptyString(existingPath.id);
    const shouldResolveProject =
      meta.hasProjectId &&
      projectInput !== undefined &&
      !isUuid(projectInput) &&
      (projectArg !== undefined ||
        itemArg !== undefined ||
        workspaceArg !== undefined ||
        rawPathId === undefined ||
        isUuid(rawPathId));

    if (meta.hasProjectId && projectInput) {
      if (isUuid(projectInput)) {
        existingPath.projectId = projectInput;
        pathChanged = true;
        if (workspaceArg && !rawPathId) {
          const ws = await resolveWorkspaceOnly(client, workspaceArg);
          if (!ws.ok) return ws;
          existingPath.id = ws.workspaceId;
        }
      } else if (shouldResolveProject) {
        const proj = await resolveProjectCode(client, cache, scope, projectInput, workspaceHint, forceRefresh);
        if (!proj.ok) return proj;
        existingPath.id = proj.value.workspaceId;
        existingPath.projectId = proj.value.projectId;
        pathChanged = true;
        skippedWorkspaces = proj.value.skippedWorkspaces;
        if (proj.fromCache) {
          usedCachedId = true;
          cachedProjectCode = projectInput;
          cachedProjectId = proj.value.projectId;
        }
      }
    } else if (meta.hasWorkspaceId && workspaceArg) {
      const ws = await resolveWorkspaceOnly(client, workspaceArg);
      if (!ws.ok) return ws;
      existingPath.id = ws.workspaceId;
      pathChanged = true;
    }

    if (meta.itemParam && meta.itemKind && itemInput) {
      const wsId = asNonEmptyString(existingPath.id);
      const projId = asNonEmptyString(existingPath.projectId);
      if (wsId && projId && isUuid(wsId) && isUuid(projId)) {
        const resolvedItem = await resolveItemCode(
          client, cache, scope, operationId, wsId, projId, meta.itemKind, itemInput, forceRefresh
        );
        if (!resolvedItem.ok) return resolvedItem;
        existingPath[meta.itemParam] = resolvedItem.value;
        pathChanged = true;
        if (resolvedItem.fromCache) {
          usedCachedId = true;
          cachedItem = { workspaceId: wsId, projectId: projId, kind: meta.itemKind, code: itemInput };
        }
      } else if (!isUuid(itemInput) && DIRECT_CODE_OPERATIONS.has(operationId)) {
        existingPath[meta.itemParam] = formatItemCode(itemInput);
        pathChanged = true;
      } else {
        existingPath[meta.itemParam] = itemInput;
        pathChanged = true;
      }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (pathChanged || nextInput.path !== undefined) {
    nextInput.path = existingPath;
  }

  let createId: string | undefined;
  if (needsGeneratedBodyId(method, inputSchema) && isPlainRecord(nextInput.body)) {
    const bodyClone = { ...nextInput.body };
    const existingId = asNonEmptyString(bodyClone.id);
    if (existingId) {
      createId = existingId;
    } else {
      createId = generateUuidV7();
      bodyClone.id = createId;
      nextInput.body = bodyClone;
    }
  }

  return {
    ok: true,
    input: nextInput,
    usedCachedId,
    cachedProjectCode,
    cachedProjectId,
    cachedItem,
    skippedWorkspaces,
    createId
  };
}
