// FR-10.13
export const PENDING_TASK_GROUP_TTL_MS = 10 * 60 * 1000;

export interface PendingTaskGroupIds {
  readonly groupId: string;
  readonly taskIds: readonly string[];
}

interface PendingEntry {
  readonly ids: PendingTaskGroupIds;
  readonly createdAtMs: number;
}

export class PendingTaskGroupStore {
  private readonly scopes = new Map<string, Map<string, PendingEntry>>();

  constructor(private readonly now: () => number = Date.now) {}

  get(scope: string, fingerprint: string): PendingTaskGroupIds | undefined {
    const bucket = this.scopes.get(scope);
    if (!bucket) return undefined;
    this.pruneBucket(bucket);
    const entry = bucket.get(fingerprint);
    if (bucket.size === 0) {
      this.scopes.delete(scope);
    }
    return entry?.ids;
  }

  save(scope: string, fingerprint: string, ids: PendingTaskGroupIds): void {
    let bucket = this.scopes.get(scope);
    if (!bucket) {
      bucket = new Map<string, PendingEntry>();
      this.scopes.set(scope, bucket);
    }
    this.pruneBucket(bucket);
    bucket.set(fingerprint, { ids, createdAtMs: this.now() });
  }

  clear(scope: string, fingerprint: string): void {
    const bucket = this.scopes.get(scope);
    if (!bucket) return;
    bucket.delete(fingerprint);
    if (bucket.size === 0) {
      this.scopes.delete(scope);
    }
  }

  private pruneBucket(bucket: Map<string, PendingEntry>): void {
    const cutoff = this.now() - PENDING_TASK_GROUP_TTL_MS;
    for (const [key, entry] of bucket.entries()) {
      if (entry.createdAtMs < cutoff) {
        bucket.delete(key);
      }
    }
  }
}
