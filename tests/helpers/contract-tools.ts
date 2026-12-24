// Shared helper for contract everyday operation measurements (S01, S06)
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import type { McpOperationSummary } from '../../src/operations/list.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

interface RawOpenApiDoc {
  paths?: Record<string, Record<string, Record<string, unknown>>>;
  components?: Record<string, unknown>;
}

export function loadContractOp(operationId: string): McpOperationSummary | undefined {
  const raw = readFileSync(join(repoRoot, 'contract', 'openapi.yaml'), 'utf8');
  const doc = yaml.load(raw) as RawOpenApiDoc;
  return extractContractOps(doc, (op) => op.operationId === operationId)[0];
}

export function loadContractEverydayOps(): McpOperationSummary[] {
  const raw = readFileSync(join(repoRoot, 'contract', 'openapi.yaml'), 'utf8');
  const doc = yaml.load(raw) as RawOpenApiDoc;
  return extractContractOps(doc, (op) => typeof op['x-mcp-tool'] === 'string');
}

function extractContractOps(
  doc: RawOpenApiDoc,
  predicate: (op: Record<string, unknown>) => boolean
): McpOperationSummary[] {
  const components = doc.components ?? {};

  const resolveNode = (node: unknown, seen = new Set<string>()): unknown => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((entry) => resolveNode(entry, seen));
    const rec = node as Record<string, unknown>;
    if (typeof rec.$ref === 'string') {
      if (seen.has(rec.$ref)) return { type: 'object' };
      const next = new Set(seen);
      next.add(rec.$ref);
      let cur: unknown = { components };
      for (const seg of rec.$ref.replace(/^#\//, '').split('/')) {
        cur = (cur as Record<string, unknown> | undefined)?.[seg];
      }
      return resolveNode(cur, next);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'example' || k === 'examples') continue;
      out[k] = resolveNode(v, seen);
    }
    return out;
  };

  const ops: McpOperationSummary[] = [];
  for (const [pathKey, pathItem] of Object.entries(doc.paths ?? {})) {
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const method of Object.keys(pathItem)) {
      if (!HTTP_METHODS.has(method)) continue;
      const op = pathItem[method];
      if (!op || !predicate(op)) continue;
      const params = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])].map(
        (p) => resolveNode(p) as Record<string, unknown>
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
        props.path = {
          type: 'object',
          properties: pathProps,
          ...(pathReq.length > 0 ? { required: pathReq } : {}),
          additionalProperties: false
        };
        if (pathReq.length > 0) req.push('path');
      }
      if (Object.keys(queryProps).length > 0) {
        props.query = {
          type: 'object',
          properties: queryProps,
          ...(queryReq.length > 0 ? { required: queryReq } : {}),
          additionalProperties: false
        };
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
      ops.push({
        operationId: String(op.operationId),
        method: method.toUpperCase() as McpOperationSummary['method'],
        path: pathKey,
        summary: typeof op.summary === 'string' ? op.summary : '',
        tags: Array.isArray(op.tags) ? op.tags.map(String) : [],
        access: method === 'get' ? 'read' : 'write',
        destructive: op['x-mcp'] === 'destructive',
        tool: typeof op['x-mcp-tool'] === 'string' ? op['x-mcp-tool'] : null,
        inputSchema: {
          type: 'object',
          properties: props,
          ...(req.length > 0 ? { required: req } : {}),
          additionalProperties: false
        }
      });
    }
  }
  return ops;
}
