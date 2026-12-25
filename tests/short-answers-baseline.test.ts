// FR-10, MC-AC27, MC-AC28, MC-AC29, MC-AC30, MC-AC31, MC-AC32
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { createToolSuccess } from '../src/tools/call.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { FINISH_TOOL } from '../src/tools/finish.js';
import { WHAT_CHANGED_TOOL } from '../src/tools/what-changed.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import {
  activityFixture,
  changePreviewFixture,
  featureSpecFixture,
  featureWithTracksFixture
} from './fixtures/short-answers/data-detail.js';
import {
  backlogIdeasFixture,
  planFeaturesFixture,
  projectsHarborlineFixture,
  projectsNorthgateFixture,
  tasksFixture,
  workspacesFixture
} from './fixtures/short-answers/data-items.js';
import { answerChars, jsonChars, structuredChars, textChars } from './helpers/answer-size.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface OpenApiDoc {
  paths?: Record<string, Record<string, Record<string, unknown>>>;
}

function measureEverydayToolSchemasFromContract(): {
  count: number;
  compactChars: number;
  prettyChars: number;
  compactedTotalChars: number;
} {
  const raw = readFileSync(join(repoRoot, 'contract', 'openapi.yaml'), 'utf8');
  const doc = yaml.load(raw) as OpenApiDoc;
  const components = (doc as { components?: { schemas?: Record<string, unknown>; parameters?: Record<string, unknown>; requestBodies?: Record<string, unknown> } }).components ?? {};

  const resolveNode = (node: unknown, seen = new Set<string>()): unknown => {
    if (!node || typeof node !== 'object') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => resolveNode(item, seen));
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.$ref === 'string') {
      if (seen.has(rec.$ref)) {
        return { type: 'object' };
      }
      const next = new Set(seen);
      next.add(rec.$ref);
      const parts = rec.$ref.replace(/^#\//, '').split('/');
      let cur: unknown = { components };
      for (const part of parts) {
        cur = (cur as Record<string, unknown> | undefined)?.[part];
      }
      return resolveNode(cur, next);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'example' || k === 'examples') {
        continue;
      }
      out[k] = resolveNode(v, seen);
    }
    return out;
  };

  const tools: Record<string, unknown>[] = [];
  const summaries: Array<{
    operationId: string;
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    summary: string;
    tags: string[];
    access: 'read' | 'write';
    destructive: boolean;
    tool: string;
    inputSchema: Record<string, unknown>;
  }> = [];
  for (const [pathKey, item] of Object.entries(doc.paths ?? {})) {
    const sharedParams = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      const op = item[method];
      if (!op || typeof op['x-mcp-tool'] !== 'string') {
        continue;
      }
      const params = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])].map((p) =>
        resolveNode(p) as Record<string, unknown>
      );
      const pathProps: Record<string, unknown> = {};
      const pathReq: string[] = [];
      const queryProps: Record<string, unknown> = {};
      const queryReq: string[] = [];
      for (const prm of params) {
        const schema = (prm.schema as Record<string, unknown> | undefined) ?? {};
        const merged = {
          ...schema,
          ...(typeof prm.description === 'string' ? { description: prm.description } : {})
        };
        const name = String(prm.name);
        if (prm.in === 'path') {
          pathProps[name] = merged;
          if (prm.required === true) pathReq.push(name);
        } else if (prm.in === 'query') {
          queryProps[name] = merged;
          if (prm.required === true) queryReq.push(name);
        }
      }
      const props: Record<string, unknown> = {};
      const req: string[] = [];
      if (Object.keys(pathProps).length > 0) {
        props.path = { type: 'object', properties: pathProps, ...(pathReq.length > 0 ? { required: pathReq } : {}), additionalProperties: false };
        if (pathReq.length > 0) req.push('path');
      }
      if (Object.keys(queryProps).length > 0) {
        props.query = { type: 'object', properties: queryProps, ...(queryReq.length > 0 ? { required: queryReq } : {}), additionalProperties: false };
        if (queryReq.length > 0) req.push('query');
      }
      if (op.requestBody !== undefined) {
        const rb = resolveNode(op.requestBody) as Record<string, unknown>;
        const content = rb.content as Record<string, Record<string, unknown>> | undefined;
        const bodySchema = content?.['application/json']?.schema;
        if (bodySchema !== undefined) {
          props.body = bodySchema;
          if (rb.required === true) req.push('body');
        }
      }
      const inputSchema = { type: 'object', properties: props, ...(req.length > 0 ? { required: req } : {}), additionalProperties: false };
      tools.push({
        name: op['x-mcp-tool'],
        description: typeof op.summary === 'string' ? op.summary : '',
        inputSchema,
        annotations: {
          readOnlyHint: method === 'get',
          destructiveHint: op['x-mcp'] === 'destructive',
          idempotentHint: method === 'get' || method === 'put',
          openWorldHint: false
        }
      });
      summaries.push({
        operationId: String(op.operationId),
        method: method.toUpperCase() as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        path: pathKey,
        summary: typeof op.summary === 'string' ? op.summary : '',
        tags: Array.isArray(op.tags) ? op.tags.map(String) : [],
        access: method === 'get' ? 'read' : 'write',
        destructive: op['x-mcp'] === 'destructive',
        tool: op['x-mcp-tool'],
        inputSchema
      });
    }
  }

  const allCompacted = [
    ...buildEverydayTools(summaries),
    ...(summaries.some((s) => s.operationId === 'changeFeatureStatus' || s.operationId === 'completeProjectTask') ? [] : [FINISH_TOOL]),
    WHAT_CHANGED_TOOL,
    FIND_OPERATIONS_TOOL,
    DESCRIBE_OPERATION_TOOL,
    RUN_OPERATION_TOOL
  ];
  return {
    count: tools.length,
    compactChars: JSON.stringify(tools).length,
    prettyChars: JSON.stringify(tools, null, 2).length,
    compactedTotalChars: JSON.stringify(allCompacted).length
  };
}

describe('S01 short-answers fixtures, budgets, and baseline sizes', () => {
  it('MC_AC27_fixture_18_backlog_ideas_matches_api_shape', () => {
    expect(backlogIdeasFixture.items).toHaveLength(18);
    expect(backlogIdeasFixture.items.every((f) => f.status === 'backlog')).toBe(true);
    expect(backlogIdeasFixture.totalCount).toBe(18);
  });

  it('MC_AC27_fixture_plan_features_has_late_and_blocked_items', () => {
    expect(planFeaturesFixture.items).toHaveLength(5);
    expect(planFeaturesFixture.items.some((f) => f.health.colour === 'amber')).toBe(true);
    expect(planFeaturesFixture.items.some((f) => f.status === 'blocked' && f.waitingFor.length > 0)).toBe(true);
  });

  it('MC_AC27_fixture_tasks_has_14_items_and_private_flag', () => {
    expect(tasksFixture.items).toHaveLength(14);
    expect(tasksFixture.items.some((t) => t.private)).toBe(true);
    expect(tasksFixture.items.some((t) => t.blocks)).toBe(true);
  });

  it('MC_AC29_fixture_feature_with_7_tracks_and_20000_char_spec', () => {
    expect(featureWithTracksFixture.tracksSummary).toHaveLength(7);
    expect(featureSpecFixture.requirements.length).toBe(20_000);
    expect(featureSpecFixture.requirements).toContain('UNIQUE_SPEC_LINE:');
  });

  it('MC_AC28_fixture_projects_include_unique_and_duplicate_code_across_workspaces', () => {
    expect(workspacesFixture.items).toHaveLength(2);
    expect(projectsNorthgateFixture.items.some((p) => p.code === 'LMN01')).toBe(true);
    expect(projectsHarborlineFixture.items.some((p) => p.code === 'LMN01')).toBe(false);
    expect(projectsNorthgateFixture.items.some((p) => p.code === 'OPS04')).toBe(true);
    expect(projectsHarborlineFixture.items.some((p) => p.code === 'OPS04')).toBe(true);
  });

  it('MC_AC30_fixture_60_activity_entries_and_preview_with_3_moves_and_1_warning', () => {
    expect(activityFixture.items).toHaveLength(60);
    expect(activityFixture.nextCursor).toBeTruthy();
    expect(changePreviewFixture.moves).toHaveLength(3);
    expect(changePreviewFixture.warnings).toHaveLength(1);
    expect(changePreviewFixture.questions).toHaveLength(1);
  });

  it('MC_AC27_MC_AC30_MC_AC32_budgets_table_and_size_helper_measure_baseline', () => {
    expect(SIZE_BUDGETS).toEqual({
      backlogIdeas18: 2_000,
      finish: 300,
      everydayTools: 20_000,
      upNext10: 1_200
    });

    const cases: readonly { label: string; payload: unknown }[] = [
      { label: '18 backlog ideas', payload: backlogIdeasFixture },
      { label: '5 plan features', payload: planFeaturesFixture },
      { label: '14 tasks', payload: tasksFixture },
      { label: '1 feature (7 tracks)', payload: featureWithTracksFixture },
      { label: '20k spec', payload: featureSpecFixture },
      { label: '60 activity entries', payload: activityFixture },
      { label: 'preview (3 moves, 1 warning)', payload: changePreviewFixture },
      { label: 'workspaces', payload: workspacesFixture },
      { label: 'projects (northgate)', payload: projectsNorthgateFixture }
    ];

    for (const c of cases) {
      const result = createToolSuccess(c.payload, 200);
      expect(textChars(result)).toBeGreaterThan(0);
      expect(structuredChars(result)).toBe(0);
      expect(answerChars(result)).toBe(textChars(result));
      const fullResult = createToolSuccess(c.payload, 200, [], 'full');
      expect(jsonChars(c.payload)).toBe(textChars(fullResult));
    }

    const toolStats = measureEverydayToolSchemasFromContract();
    expect(toolStats.count).toBeGreaterThan(0);
    expect(toolStats.compactChars).toBeGreaterThan(0);
    expect(toolStats.prettyChars).toBeGreaterThan(toolStats.compactChars);
  });

  it('MC_AC27_budget_18_backlog_ideas_at_most_2000_chars', () => {
    const result = createToolSuccess(backlogIdeasFixture, 200);
    expect(answerChars(result)).toBeLessThanOrEqual(SIZE_BUDGETS.backlogIdeas18);
  });

  it('MC_AC30_budget_finish_at_most_300_chars', () => {
    const doneFeature = {
      ...featureWithTracksFixture,
      status: 'done',
      tracksSummary: featureWithTracksFixture.tracksSummary.map((t) => ({ ...t, level: 'done' }))
    };
    const result = createToolSuccess(doneFeature, 200, [], 'short', 'changeFeatureStatus', {
      method: 'POST',
      body: { to: 'done', tracks: 'finish' }
    });
    expect(answerChars(result)).toBeLessThanOrEqual(SIZE_BUDGETS.finish);
  });

  it('MC_AC32_budget_all_everyday_tools_at_most_20000_chars', () => {
    const stats = measureEverydayToolSchemasFromContract();
    expect(stats.compactedTotalChars).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });
});
