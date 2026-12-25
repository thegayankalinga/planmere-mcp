// FR-4.6, FR-10.11, FR-10.13, MC-AC32
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { formatTaskGroupShort } from '../format/task-group-short.js';
import type { McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';
import { IdResolverCache } from '../resolve/cache.js';
import { generateUuidV7, isUuid } from '../resolve/codes.js';
import { resolveProjectCode, resolveWorkspaceOnly } from '../resolve/lookup.js';
import {
  createToolError,
  extractDetail,
  fillPathTemplate,
  isPlainObject,
  validateSchema,
  type DetailLevel
} from './call.js';
import { PendingTaskGroupStore, type PendingTaskGroupIds } from './create-task-group-store.js';
import { resolveToolInputSchema, type EverydayToolDeps } from './everyday.js';

const ALLOWED_ARGS = new Set(['workspace', 'project', 'name', 'notes', 'in_order', 'private', 'tasks']);
const ALLOWED_TASK_ARGS = new Set(['name', 'notes', 'dueDate', 'needsAbout']);
const fallbackStores = new WeakMap<McpHttpClient, PendingTaskGroupStore>();

export const CREATE_TASK_GROUP_TOOL: Tool = {
  name: 'create_task_group',
  description: 'Create a task group with its tasks.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string' },
      project: { type: 'string' },
      name: { type: 'string' },
      notes: { type: 'string' },
      in_order: { type: 'boolean' },
      private: { type: 'boolean' },
      tasks: {
        type: 'array',
        description: 'Steps are - [ ] lines in the notes.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            notes: { type: 'string' },
            dueDate: { type: 'string' },
            needsAbout: { type: 'string' }
          },
          required: ['name']
        }
      },
      detail: { type: 'string', enum: ['short', 'full'] }
    },
    required: ['project', 'name']
  },
  annotations: { destructiveHint: false, openWorldHint: false }
};

interface ParsedChildTask {
  readonly name: string;
  readonly notes: string | null | undefined;
  readonly dueDate: string | null | undefined;
  readonly needsAbout: string | null | undefined;
}

interface ParsedCreateGroupArgs {
  readonly workspace: string | undefined;
  readonly project: string;
  readonly name: string;
  readonly notes: string | null | undefined;
  readonly inOrder: boolean | undefined;
  readonly isPrivate: boolean | undefined;
  readonly tasks: readonly ParsedChildTask[];
  readonly detail: DetailLevel;
}

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function getStore(deps: EverydayToolDeps): PendingTaskGroupStore {
  if (deps.pendingTaskGroups) return deps.pendingTaskGroups;
  let store = fallbackStores.get(deps.client);
  if (!store) {
    store = new PendingTaskGroupStore();
    fallbackStores.set(deps.client, store);
  }
  return store;
}

function parseNullableString(
  raw: unknown,
  field: string
): { readonly ok: true; readonly value: string | null | undefined } | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || typeof raw === 'string') return { ok: true, value: raw };
  return { ok: false, error: `Invalid input: ${field}: must be a string` };
}

function parseChildTasks(
  rawTasks: unknown
): { readonly ok: true; readonly value: ParsedChildTask[] } | { readonly ok: false; readonly error: string } {
  if (rawTasks === undefined) return { ok: true, value: [] };
  if (!Array.isArray(rawTasks)) return { ok: false, error: 'Invalid input: tasks: must be an array' };
  const parsed: ParsedChildTask[] = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const item = rawTasks[i];
    if (!isPlainObject(item)) return { ok: false, error: `Invalid input: tasks.${i}: must be an object` };
    for (const key of Object.keys(item)) {
      if (!ALLOWED_TASK_ARGS.has(key)) {
        return { ok: false, error: `Invalid input: tasks.${i}.${key}: unexpected field` };
      }
    }
    const name = asNonEmpty(getOwn(item, 'name'));
    if (!name) return { ok: false, error: `Invalid input: tasks.${i}.name: missing required field` };
    const notesRes = parseNullableString(getOwn(item, 'notes'), `tasks.${i}.notes`);
    if (!notesRes.ok) return notesRes;
    const dueRes = parseNullableString(getOwn(item, 'dueDate'), `tasks.${i}.dueDate`);
    if (!dueRes.ok) return dueRes;
    const needsRes = parseNullableString(getOwn(item, 'needsAbout'), `tasks.${i}.needsAbout`);
    if (!needsRes.ok) return needsRes;
    parsed.push({
      name,
      notes: notesRes.value,
      dueDate: dueRes.value,
      needsAbout: needsRes.value
    });
  }
  return { ok: true, value: parsed };
}

function parseCreateGroupArgs(
  rawArgs: unknown
): { readonly ok: true; readonly value: ParsedCreateGroupArgs } | { readonly ok: false; readonly error: string } {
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

  const project = asNonEmpty(getOwn(input, 'project'));
  if (!project) return { ok: false, error: 'Invalid input: project: missing required field' };
  const name = asNonEmpty(getOwn(input, 'name'));
  if (!name) return { ok: false, error: 'Invalid input: name: missing required field' };

  const notesRes = parseNullableString(getOwn(input, 'notes'), 'notes');
  if (!notesRes.ok) return notesRes;

  const rawInOrder = getOwn(input, 'in_order');
  if (rawInOrder !== undefined && typeof rawInOrder !== 'boolean') {
    return { ok: false, error: 'Invalid input: in_order: must be a boolean' };
  }
  const rawPrivate = getOwn(input, 'private');
  if (rawPrivate !== undefined && typeof rawPrivate !== 'boolean') {
    return { ok: false, error: 'Invalid input: private: must be a boolean' };
  }

  const tasksRes = parseChildTasks(getOwn(input, 'tasks'));
  if (!tasksRes.ok) return tasksRes;

  return {
    ok: true,
    value: {
      workspace,
      project,
      name,
      notes: notesRes.value,
      inOrder: rawInOrder,
      isPrivate: rawPrivate,
      tasks: tasksRes.value,
      detail: detailRes.detail
    }
  };
}

function buildFingerprint(
  workspaceId: string,
  projectId: string,
  parsed: ParsedCreateGroupArgs
): string {
  return JSON.stringify({
    workspaceId,
    projectId,
    name: parsed.name,
    notes: parsed.notes ?? null,
    inOrder: parsed.inOrder ?? false,
    private: parsed.isPrivate ?? false,
    tasks: parsed.tasks.map((t) => ({
      name: t.name,
      notes: t.notes ?? null,
      dueDate: t.dueDate ?? null,
      needsAbout: t.needsAbout ?? null
    }))
  });
}

async function resolveProjectIds(
  deps: EverydayToolDeps,
  parsed: ParsedCreateGroupArgs
): Promise<
  | { readonly ok: true; readonly workspaceId: string; readonly projectId: string; readonly skipped: readonly string[] }
  | { readonly ok: false; readonly error: string }
> {
  if (isUuid(parsed.project)) {
    if (!parsed.workspace) {
      return { ok: false, error: 'Pass workspace (name or ID) when using a project UUID.' };
    }
    const ws = await resolveWorkspaceOnly(deps.client, parsed.workspace);
    if (!ws.ok) return ws;
    return { ok: true, workspaceId: ws.workspaceId, projectId: parsed.project, skipped: [] };
  }
  const idCache = deps.idCache ?? new IdResolverCache();
  const resolved = await resolveProjectCode(
    deps.client,
    idCache,
    deps.client.cacheScope,
    parsed.project,
    parsed.workspace,
    false
  );
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    workspaceId: resolved.value.workspaceId,
    projectId: resolved.value.projectId,
    skipped: resolved.value.skippedWorkspaces
  };
}

export async function handleCreateTaskGroup(
  deps: EverydayToolDeps,
  args: unknown
): Promise<CallToolResult> {
  const cached = deps.operationCache.getCached();
  if (cached === undefined) {
    return createToolError(
      deps.operationCache.getLastError() ?? 'Planmere operations list is unavailable.',
      deps.secrets
    );
  }
  const op = cached.items.find((item) => item.operationId === 'createTaskGroup');
  if (!op) return createToolError('createTaskGroup operation is unavailable.', deps.secrets);

  const parsedRes = parseCreateGroupArgs(args);
  if (!parsedRes.ok) return createToolError(parsedRes.error, deps.secrets);
  const parsed = parsedRes.value;

  const schemaRes = await resolveToolInputSchema(deps, op);
  if (!schemaRes.ok) return createToolError(schemaRes.error, deps.secrets);

  const projRes = await resolveProjectIds(deps, parsed);
  if (!projRes.ok) return createToolError(projRes.error, deps.secrets);

  const store = getStore(deps);
  const fingerprint = buildFingerprint(projRes.workspaceId, projRes.projectId, parsed);
  const existing = store.get(deps.client.cacheScope, fingerprint);
  const reused = existing !== undefined && existing.taskIds.length === parsed.tasks.length;
  const ids: PendingTaskGroupIds = reused
    ? existing
    : { groupId: generateUuidV7(), taskIds: parsed.tasks.map(() => generateUuidV7()) };

  const body: Record<string, unknown> = { id: ids.groupId, name: parsed.name };
  if (parsed.notes !== undefined) body.notes = parsed.notes;
  if (parsed.inOrder !== undefined) body.inOrder = parsed.inOrder;
  if (parsed.isPrivate !== undefined) body.private = parsed.isPrivate;
  if (parsed.tasks.length > 0) {
    body.tasks = parsed.tasks.map((task, idx) => {
      const child: Record<string, unknown> = { id: ids.taskIds[idx]!, name: task.name };
      if (task.notes !== undefined) child.notes = task.notes;
      if (task.dueDate !== undefined) child.dueDate = task.dueDate;
      if (task.needsAbout !== undefined) child.needsAbout = task.needsAbout;
      return child;
    });
  }

  const pathParams = { id: projRes.workspaceId, projectId: projRes.projectId };
  const valError = validateSchema(schemaRes.schema, { path: pathParams, body });
  if (valError !== undefined) return createToolError(valError, deps.secrets);

  const filled = fillPathTemplate(op.path, pathParams);
  if (!filled.ok) return createToolError(filled.error, deps.secrets);

  try {
    const response = await deps.client.request<unknown>({
      method: op.method,
      path: filled.path,
      body
    });
    store.clear(deps.client.cacheScope, fingerprint);
    const text =
      parsed.detail === 'full'
        ? JSON.stringify(response.data)
        : formatTaskGroupShort(response.data, {
            fallbackName: parsed.name,
            fallbackInOrder: parsed.inOrder === true,
            fallbackPrivate: parsed.isPrivate === true,
            reused,
            skipped: projRes.skipped
          });
    return { content: [{ type: 'text', text: redact(text, deps.secrets) }] };
  } catch (err) {
    const isUnclear = !(err instanceof McpHttpError) || err.status === undefined || err.status >= 500;
    if (isUnclear) {
      store.save(deps.client.cacheScope, fingerprint, ids);
      return createToolError(
        `${errMsg(err)}\nUnclear result for task group ${ids.groupId}. Retrying the same create_task_group call within 10 minutes will reuse the same IDs so nothing is created twice.`,
        deps.secrets
      );
    }
    if (err instanceof McpHttpError && err.status === 409 && err.code === 'id_taken') {
      store.clear(deps.client.cacheScope, fingerprint);
    }
    return createToolError(errMsg(err), deps.secrets);
  }
}
