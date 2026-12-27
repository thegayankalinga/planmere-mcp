// FR-10.11, MC-AC32
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { SPEC_TOOL_SCHEMA_EXTRAS } from '../format/spec-short.js';
import { getOperationPathMeta } from '../resolve/resolver.js';
import { isPlainObject } from './call.js';

export const DECISIONS_DESCRIPTION = 'Answers to a preview, see describe_operation.';
export const BASED_ON_VERSION_DESCRIPTION = 'Preview version.';

export const COMPACT_DETAIL_SCHEMA = {
  type: 'string',
  enum: ['short', 'full']
} as const;

const MAX_DESCRIPTION_CHARS = 100;

const STRIP_SCHEMA_KEYWORDS = new Set([
  'pattern',
  'format',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'default',
  'title',
  'nullable',
  'additionalProperties',
  'readOnly',
  'writeOnly',
  'deprecated',
  'example',
  'examples',
  '$schema',
  '$id',
  '$comment'
]);

const RULE_TOKEN_PATTERN =
  /\b(?:(?:FR|NFR|BR|AC|MC|SC|WS|AU|SE)-[A-Z0-9.]+|D\d+|P[\d.]+|Q\d+|EN\d+|PI\d+[a-z]?|GR\d+|RR\d+|R\d+|(?:spec|architecture)-[a-z-]+\.md)\b/gi;

const PAREN_RULE_TEST =
  /\b(?:(?:FR|NFR|BR|AC|MC|SC|WS|AU|SE)-[A-Z0-9]+|(?:spec|architecture)-[a-z-]+|D\d+|P\d+|EN\d+|PI\d+|GR\d+|RR\d+)\b/i;

function stripRuleParens(input: string): string {
  return input.replace(/\(([^()]*)\)/g, (full, inner: string) =>
    PAREN_RULE_TEST.test(inner) ? '' : full
  );
}

export function cleanDescription(raw: string): string {
  if (typeof raw !== 'string') {
    return '';
  }
  let text = raw.replace(/\s+/g, ' ').trim();
  if (text.length === 0) {
    return '';
  }

  text = stripRuleParens(text);
  text = text.replace(RULE_TOKEN_PATTERN, '');
  text = text.replace(/\(\s*[,;:\s]*\)/g, '');
  text = text.replace(/\s+([.,!?;:])/g, '$1');
  text = text.replace(/\s+/g, ' ').trim();

  const sentenceEnd = /[.!?](?:\s|$)/.exec(text);
  if (sentenceEnd !== null) {
    text = text.slice(0, sentenceEnd.index + 1).trim();
  }

  if (text.length > MAX_DESCRIPTION_CHARS) {
    text = `${text.slice(0, MAX_DESCRIPTION_CHARS - 3).trimEnd()}...`;
  }
  return text;
}

function flattenAllOf(node: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(node.allOf)) {
    return node;
  }
  const mergedProps: Record<string, unknown> = {};
  const mergedReq = new Set<string>(
    Array.isArray(node.required) ? node.required.filter((v): v is string => typeof v === 'string') : []
  );

  for (const part of node.allOf) {
    if (!isPlainObject(part)) {
      return node;
    }
    const flatPart = flattenAllOf(part);
    if (
      (flatPart.type !== undefined && flatPart.type !== 'object') ||
      flatPart.oneOf !== undefined ||
      flatPart.anyOf !== undefined
    ) {
      return node;
    }
    if (isPlainObject(flatPart.properties)) {
      Object.assign(mergedProps, flatPart.properties);
    }
    if (Array.isArray(flatPart.required)) {
      for (const reqItem of flatPart.required) {
        if (typeof reqItem === 'string') {
          mergedReq.add(reqItem);
        }
      }
    }
  }

  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'allOf' && key !== 'properties' && key !== 'required') {
      rest[key] = value;
    }
  }
  if (isPlainObject(node.properties)) {
    Object.assign(mergedProps, node.properties);
  }

  return {
    type: 'object',
    ...rest,
    properties: mergedProps,
    ...(mergedReq.size > 0 ? { required: [...mergedReq] } : {})
  };
}

function isNullSchema(value: unknown): boolean {
  return isPlainObject(value) && value.type === 'null';
}

export function compactSchemaNode(node: unknown, keyName?: string, isTop = true): unknown {
  if (!node || typeof node !== 'object') {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => compactSchemaNode(item, undefined, false));
  }
  if (keyName === 'decisions') {
    return {
      type: 'array',
      items: { type: 'object' },
      description: DECISIONS_DESCRIPTION
    };
  }

  const flat = flattenAllOf(node as Record<string, unknown>);
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(flat)) {
    if (STRIP_SCHEMA_KEYWORDS.has(key) || key === 'description') {
      continue;
    }
    if (key === 'properties' && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value)) {
        props[propKey] = compactSchemaNode(propVal, propKey, false);
      }
      out.properties = props;
      continue;
    }
    if ((key === 'oneOf' || key === 'anyOf') && Array.isArray(value)) {
      const nonNull = value.filter((branch) => !isNullSchema(branch));
      const hasNull = nonNull.length < value.length;
      if (nonNull.length === 1) {
        const inner = compactSchemaNode(nonNull[0], keyName, false);
        if (isPlainObject(inner)) {
          const cloned: Record<string, unknown> = { ...inner };
          if (hasNull && typeof cloned.type === 'string') {
            cloned.type = [cloned.type, 'null'];
          }
          if (hasNull && Array.isArray(cloned.enum) && !cloned.enum.includes(null)) {
            cloned.enum = [...cloned.enum, null];
          }
          Object.assign(out, cloned);
          continue;
        }
      }
      out[key] = value.map((branch) => compactSchemaNode(branch, undefined, false));
      continue;
    }
    out[key] = compactSchemaNode(value, undefined, false);
  }

  if (!isTop && out.type === 'object' && isPlainObject(out.properties)) {
    delete out.type;
  }

  if (keyName === 'basedOnVersion') {
    out.description = BASED_ON_VERSION_DESCRIPTION;
  }

  return out;
}

export function compactEverydayInputSchema(
  schema: unknown,
  pathTemplate: string,
  toolName?: string
): Tool['inputSchema'] {
  const compacted = compactSchemaNode(schema);
  const base: Record<string, unknown> =
    isPlainObject(compacted) && compacted.type === 'object'
      ? { ...compacted }
      : { type: 'object', properties: {} };

  const existingProps = isPlainObject(base.properties) ? { ...base.properties } : {};
  const required = new Set<string>(
    Array.isArray(base.required) ? base.required.filter((v): v is string => typeof v === 'string') : []
  );

  const meta = getOperationPathMeta(pathTemplate);
  const pathNode = isPlainObject(existingProps.path) ? existingProps.path : undefined;
  const pathProps = pathNode && isPlainObject(pathNode.properties) ? pathNode.properties : {};
  const pathReq = new Set<string>(
    pathNode && Array.isArray(pathNode.required)
      ? pathNode.required.filter((v): v is string => typeof v === 'string')
      : []
  );

  delete existingProps.path;
  required.delete('path');

  if (meta.hasWorkspaceId) {
    existingProps.workspace = { type: 'string' };
  }
  if (meta.hasProjectId) {
    existingProps.project = { type: 'string' };
  }
  if (meta.itemParam) {
    existingProps.item = { type: 'string' };
  }

  for (const [paramName, paramSchema] of Object.entries(pathProps)) {
    if (
      (paramName === 'id' && meta.hasWorkspaceId) ||
      (paramName === 'projectId' && meta.hasProjectId) ||
      (paramName === meta.itemParam && meta.itemParam !== undefined)
    ) {
      continue;
    }
    existingProps[paramName] = paramSchema;
    if (pathReq.has(paramName)) {
      required.add(paramName);
    }
  }

  // Without its type, an AI app sends an argument as text and validation refuses it. Deeper levels may omit it.
  for (const [name, value] of Object.entries(existingProps)) {
    if (isPlainObject(value) && value.type === undefined && isPlainObject(value.properties)) {
      existingProps[name] = { type: 'object', ...value };
    }
  }

  if (toolName === 'get_feature_spec') {
    Object.assign(existingProps, SPEC_TOOL_SCHEMA_EXTRAS);
  }
  existingProps.detail = COMPACT_DETAIL_SCHEMA;

  const result: Record<string, unknown> = {
    type: 'object',
    properties: existingProps
  };
  if (required.size > 0) {
    result.required = [...required];
  }
  return result as Tool['inputSchema'];
}
