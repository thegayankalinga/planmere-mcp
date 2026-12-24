// FR-10.6, MC-AC28
import { isUuid, normalizeCodeKey } from './codes.js';

export type ResolvableItemKind = 'feature' | 'task';

export interface CachedProject {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projectId: string;
  readonly code: string;
  readonly skippedWorkspaces: readonly string[];
}

interface KeyCacheBucket {
  readonly projects: Map<string, CachedProject>;
  readonly items: Map<string, string>;
}

function projectCacheKey(workspaceHint: string | undefined, code: string): string {
  const codeKey = normalizeCodeKey(code);
  if (!workspaceHint) {
    return `*::${codeKey}`;
  }
  const trimmed = workspaceHint.trim();
  const wsKey = isUuid(trimmed) ? `id:${trimmed.toLowerCase()}` : `name:${trimmed.toLowerCase()}`;
  return `${wsKey}::${codeKey}`;
}

function itemCacheKey(
  workspaceId: string,
  projectId: string,
  kind: ResolvableItemKind,
  itemCode: string
): string {
  return `${workspaceId.toLowerCase()}::${projectId.toLowerCase()}::${kind}::${normalizeCodeKey(itemCode)}`;
}

export class IdResolverCache {
  private readonly buckets = new Map<string, KeyCacheBucket>();

  private getBucket(scope: string): KeyCacheBucket {
    let bucket = this.buckets.get(scope);
    if (!bucket) {
      bucket = {
        projects: new Map<string, CachedProject>(),
        items: new Map<string, string>()
      };
      this.buckets.set(scope, bucket);
    }
    return bucket;
  }

  getProject(scope: string, projectCode: string, workspaceHint?: string): CachedProject | undefined {
    const bucket = this.buckets.get(scope);
    if (!bucket) {
      return undefined;
    }
    return bucket.projects.get(projectCacheKey(workspaceHint, projectCode));
  }

  setProject(
    scope: string,
    projectCode: string,
    entry: CachedProject,
    workspaceHint?: string
  ): void {
    const bucket = this.getBucket(scope);
    bucket.projects.set(projectCacheKey(entry.workspaceId, projectCode), entry);
    bucket.projects.set(projectCacheKey(entry.workspaceName, projectCode), entry);
    if (workspaceHint) {
      bucket.projects.set(projectCacheKey(workspaceHint, projectCode), entry);
    } else {
      bucket.projects.set(projectCacheKey(undefined, projectCode), entry);
    }
  }

  evictProject(scope: string, projectCode: string, projectId?: string): void {
    const bucket = this.buckets.get(scope);
    if (!bucket) {
      return;
    }
    const codeKey = normalizeCodeKey(projectCode);
    for (const [key, entry] of bucket.projects.entries()) {
      const sameCode = key.endsWith(`::${codeKey}`) || normalizeCodeKey(entry.code) === codeKey;
      const sameId = projectId !== undefined && entry.projectId === projectId;
      if (sameCode || sameId) {
        bucket.projects.delete(key);
      }
    }
    if (projectId !== undefined) {
      const marker = `::${projectId.toLowerCase()}::`;
      for (const key of bucket.items.keys()) {
        if (key.includes(marker)) {
          bucket.items.delete(key);
        }
      }
    }
  }

  getItem(
    scope: string,
    workspaceId: string,
    projectId: string,
    kind: ResolvableItemKind,
    itemCode: string
  ): string | undefined {
    const bucket = this.buckets.get(scope);
    if (!bucket) {
      return undefined;
    }
    return bucket.items.get(itemCacheKey(workspaceId, projectId, kind, itemCode));
  }

  setItem(
    scope: string,
    workspaceId: string,
    projectId: string,
    kind: ResolvableItemKind,
    itemCode: string,
    itemId: string
  ): void {
    const bucket = this.getBucket(scope);
    bucket.items.set(itemCacheKey(workspaceId, projectId, kind, itemCode), itemId);
  }

  evictItem(
    scope: string,
    workspaceId: string,
    projectId: string,
    kind: ResolvableItemKind,
    itemCode: string
  ): void {
    const bucket = this.buckets.get(scope);
    if (!bucket) {
      return;
    }
    bucket.items.delete(itemCacheKey(workspaceId, projectId, kind, itemCode));
  }
}
