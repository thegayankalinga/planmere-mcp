// FR-10.11, FR-4.6, MC-AC32
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { PROMPT_CATALOG } from '../src/prompts/catalog.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { handleDescribeOperation, DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { cleanDescription } from '../src/tools/compact-schema.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';

function loadAllContractToolsOps() {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  return [...base, ...(activity ? [activity] : [])];
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RULE_NUMBER_PATTERN = /\b(?:FR|NFR|BR|MC-AC|WS-AC|AU-AC|SC-AC|SE|PI|GR|RR|EN)-\d|\bspec-[a-z-]+\.md/i;

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function collectKeys(node: unknown, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectKeys(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    out.add(k);
    collectKeys(v, out);
  }
  return out;
}

function collectDescriptions(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectDescriptions(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description' && typeof v === 'string') {
      out.push(v);
    } else {
      collectDescriptions(v, out);
    }
  }
  return out;
}

describe('S06 small tool descriptions (MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function startFakeServer(
    handler: (req: { method: string; url: string }) => { status: number; body: unknown }
  ): Promise<{ host: string; calls: Array<{ method: string; url: string }> }> {
    const calls: Array<{ method: string; url: string }> = [];
    const server = createServer((req, res) => {
      const entry = { method: req.method ?? 'GET', url: req.url ?? '' };
      calls.push(entry);
      const reply = handler(entry);
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    return { host: `http://127.0.0.1:${addr.port}`, calls };
  }

  it('MC_AC32_clean_description_strips_rule_numbers_one_sentence_max_100_chars', () => {
    expect(cleanDescription('Creates a feature (FR-4.1, MC-AC28). Second sentence ignored.')).toBe(
      'Creates a feature.'
    );
    expect(cleanDescription('See spec-features.md R1 for details! More text here.')).toBe(
      'See for details!'
    );
    const longText = `A ${'very '.repeat(30)}long sentence about something important.`;
    const cleaned = cleanDescription(longText);
    expect(cleaned.length).toBeLessThanOrEqual(100);
    expect(cleaned.endsWith('...')).toBe(true);
    expect(RULE_NUMBER_PATTERN.test(cleanDescription('Check D35 and NFR-2 and BR-4.'))).toBe(false);
  });

  it('MC_AC32_all_everyday_and_generic_tools_fit_20000_char_budget', () => {
    const ops = loadAllContractToolsOps();
    const everyday = buildEverydayTools(ops);
    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    const totalChars = JSON.stringify(allTools).length;

    expect(everyday.length).toBeGreaterThanOrEqual(20);
    expect(totalChars).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('MC_AC32_path_replaced_by_shortcuts_and_validation_keywords_stripped_while_keeping_structure', () => {
    const ops = loadContractEverydayOps();
    const everyday = buildEverydayTools(ops);
    const forbiddenKeywords = ['pattern', 'format', 'minLength', 'maxLength', 'minimum', 'maximum', 'additionalProperties', 'example', 'examples'];

    for (const tool of everyday) {
      const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      expect('path' in props, `${tool.name} must not expose path`).toBe(false);

      const keys = collectKeys(tool.inputSchema);
      for (const kw of forbiddenKeywords) {
        expect(keys.has(kw), `${tool.name} leaked ${kw}`).toBe(false);
      }

      expect(tool.description?.length ?? 0).toBeLessThanOrEqual(100);
      expect(RULE_NUMBER_PATTERN.test(tool.description ?? '')).toBe(false);
      for (const desc of collectDescriptions(tool.inputSchema)) {
        expect(desc.length, `${tool.name}: "${desc}"`).toBeLessThanOrEqual(100);
        expect(RULE_NUMBER_PATTERN.test(desc), `${tool.name}: "${desc}"`).toBe(false);
      }
    }

    const updateTrack = everyday.find((t) => t.name === 'update_feature_track');
    const trackProps = (updateTrack?.inputSchema.properties ?? {}) as Record<string, unknown>;
    expect(trackProps.workspace).toEqual({ type: 'string' });
    expect(trackProps.project).toEqual({ type: 'string' });
    expect(trackProps.item).toEqual({ type: 'string' });
    expect(trackProps.trackId).toEqual({ type: 'string' });

    const listFeatures = everyday.find((t) => t.name === 'list_features');
    const lfQuery = ((listFeatures?.inputSchema.properties as Record<string, unknown>)?.query as {
      properties?: Record<string, { enum?: string[]; items?: { enum?: string[] } }>;
    })?.properties;
    expect(lfQuery?.status?.items?.enum).toContain('backlog');
    expect(lfQuery?.health?.enum).toEqual(['green', 'amber', 'red', 'onHold', 'none']);

    const searchTool = everyday.find((t) => t.name === 'search');
    const searchQuery = ((searchTool?.inputSchema.properties as Record<string, unknown>)?.query as {
      required?: string[];
    });
    expect(searchQuery?.required).toEqual(['q']);
  });

  it('MC_AC32_decisions_and_basedOnVersion_stay_with_one_sentence_each', () => {
    const ops = loadContractEverydayOps();
    const everyday = buildEverydayTools(ops);
    const previewTools = [
      'create_feature',
      'update_feature',
      'set_feature_status',
      'create_task',
      'update_task',
      'reopen_task'
    ];

    for (const name of previewTools) {
      const tool = everyday.find((t) => t.name === name);
      expect(tool, `missing ${name}`).toBeDefined();
      const body = ((tool?.inputSchema.properties as Record<string, unknown>)?.body as {
        properties?: Record<string, Record<string, unknown>>;
      })?.properties;
      expect(body?.decisions, `${name}.decisions missing`).toBeDefined();
      expect(typeof body?.decisions?.description).toBe('string');
      expect((body?.decisions?.description as string).length).toBeLessThanOrEqual(100);
      expect((body?.decisions?.description as string).toLowerCase()).toContain('preview');

      expect(body?.basedOnVersion, `${name}.basedOnVersion missing`).toBeDefined();
      expect(typeof body?.basedOnVersion?.description).toBe('string');
      expect((body?.basedOnVersion?.description as string).length).toBeLessThanOrEqual(100);
      expect((body?.basedOnVersion?.description as string).toLowerCase()).toContain('preview');

      const choiceEnum = ((body?.decisions?.items as { properties?: { choice?: { enum?: string[] } } })?.properties?.choice?.enum) ?? [];
      expect(choiceEnum).toContain('keep_pin');
      expect(choiceEnum).toContain('finish');
    }
  });

  it('MC_AC32_hints_preserved_on_every_tool', () => {
    const ops = loadContractEverydayOps();
    const everyday = buildEverydayTools(ops);
    for (const tool of everyday) {
      expect(typeof tool.annotations?.readOnlyHint).toBe('boolean');
      expect(typeof tool.annotations?.destructiveHint).toBe('boolean');
    }
    for (const tool of [FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL]) {
      expect(typeof tool.annotations?.readOnlyHint).toBe('boolean');
      expect(typeof tool.annotations?.destructiveHint).toBe('boolean');
    }
  });

  it('MC_AC32_validation_still_checks_original_schema_and_describe_operation_keeps_full_detail', async () => {
    const fullDetail: McpOperationDetail = {
      operationId: 'updateItemDemo',
      method: 'PATCH',
      path: '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}',
      summary: 'Update item demo (FR-4.4). Extra detail.',
      description: 'Full description with FR-4.4 and pattern rules.',
      tags: ['Features'],
      access: 'write',
      destructive: false,
      tool: 'update_item_demo',
      inputSchema: {
        type: 'object',
        required: ['path', 'body'],
        properties: {
          path: {
            type: 'object',
            required: ['id', 'projectId', 'featureId'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              projectId: { type: 'string', format: 'uuid' },
              featureId: { type: 'string', format: 'uuid' }
            },
            additionalProperties: false
          },
          body: {
            type: 'object',
            properties: {
              code: { type: 'string', pattern: '^F-[0-9]+$', minLength: 3, maxLength: 10, description: 'Feature code (FR-4.4). Must match.' }
            },
            additionalProperties: false
          }
        },
        additionalProperties: false
      },
      successSchema: { type: 'object' }
    };

    const opList: McpOperationsResponse = {
      contractVersion: '0.71.0',
      items: [fullDetail]
    };

    const { host, calls } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') return { status: 200, body: opList };
      if (req.url === '/mcp/v1/operations/updateItemDemo') return { status: 200, body: fullDetail };
      return { status: 200, body: { ok: true } };
    });

    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    const detailCache = new Map<string, McpOperationDetail>();
    await operationCache.load();

    const bad = await handleEverydayTool(
      { client, operationCache, detailCache, secrets: [settings.mcpKey] },
      'update_item_demo',
      {
        path: {
          id: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a601',
          projectId: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a602',
          featureId: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a603'
        },
        body: { code: 'bad' }
      }
    );
    expect(bad.isError).toBe(true);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);

    const described = await handleDescribeOperation(
      { client, operationCache, detailCache, secrets: [settings.mcpKey] },
      { operationId: 'updateItemDemo' }
    );
    expect(described.isError).toBeUndefined();
    const text = described.content[0]?.type === 'text' ? described.content[0].text : '';
    expect(JSON.parse(text)).toEqual(fullDetail);
    expect(text).toContain('"pattern":"^F-[0-9]+$"');
    expect(text).toContain('"format":"uuid"');
    expect(text).toContain('"minLength":3');
    expect(text).toContain('"additionalProperties":false');
  });

  it('MC_AC32_manifest_tools_and_prompts_match_compacted_definitions', () => {
    const ops = loadAllContractToolsOps();
    const expectedTools = [
      ...buildEverydayTools(ops),
      FIND_OPERATIONS_TOOL,
      DESCRIBE_OPERATION_TOOL,
      RUN_OPERATION_TOOL
    ].map((t) => ({ name: t.name, description: t.description }));

    const manifest = JSON.parse(readFileSync(join(repoRoot, 'manifest.json'), 'utf8')) as {
      tools: Array<{ name: string; description: string }>;
      prompts: Array<{ name: string; description: string; arguments?: string[]; text: string }>;
    };

    expect(manifest.tools).toEqual(expectedTools);
    for (const tool of manifest.tools) {
      expect(tool.description.length).toBeLessThanOrEqual(100);
      expect(RULE_NUMBER_PATTERN.test(tool.description)).toBe(false);
    }
    expect(manifest.prompts.map((p) => p.name)).toEqual(PROMPT_CATALOG.map((p) => p.name));
    expect(manifest.prompts.map((p) => p.text)).toEqual(PROMPT_CATALOG.map((p) => p.text));
  });
});
