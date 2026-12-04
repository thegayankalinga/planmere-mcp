// FR-3.4, FR-3.5, MC-AC20
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { HttpMethod, HttpRequestOptions, McpHttpClient } from '../http/client.js';
import { McpHttpError } from '../http/errors.js';
import { redact } from '../log.js';

export type JsonSchemaObject = Readonly<Record<string, unknown>>;

export interface OperationCallTarget {
  readonly operationId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly inputSchema: JsonSchemaObject;
}

export type PathFillResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string };

const PATH_PARAM_PATTERN = /\{([A-Za-z0-9_.-]+)\}/g;

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  validateFormats: false,
  logger: false
});

const validatorCache = new WeakMap<object, ValidateFunction>();

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getValidator(schema: JsonSchemaObject): ValidateFunction {
  const existing = validatorCache.get(schema);
  if (existing) {
    return existing;
  }
  const compiled = ajv.compile(schema);
  validatorCache.set(schema, compiled);
  return compiled;
}

function formatInstancePath(instancePath: string): string {
  return instancePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('.');
}

function formatSingleError(err: ErrorObject): string {
  const basePath = formatInstancePath(err.instancePath);
  if (err.keyword === 'required') {
    const missing = (err.params as { missingProperty?: unknown }).missingProperty;
    if (typeof missing === 'string') {
      const field = basePath ? `${basePath}.${missing}` : missing;
      return `${field}: missing required field`;
    }
  }
  if (err.keyword === 'additionalProperties') {
    const extra = (err.params as { additionalProperty?: unknown }).additionalProperty;
    if (typeof extra === 'string') {
      const field = basePath ? `${basePath}.${extra}` : extra;
      return `${field}: unexpected field`;
    }
  }
  const field = basePath || 'input';
  return `${field}: ${err.message ?? 'invalid value'}`;
}

export function validateSchema(schema: JsonSchemaObject, data: unknown): string | undefined {
  let validate: ValidateFunction;
  try {
    validate = getValidator(schema);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Invalid operation schema: ${detail}`;
  }

  if (validate(data)) {
    return undefined;
  }

  const errors = validate.errors ?? [];
  if (errors.length === 0) {
    return 'Invalid input.';
  }
  return `Invalid input: ${errors.map(formatSingleError).join('; ')}`;
}

export function fillPathTemplate(
  pathTemplate: string,
  pathParams: Readonly<Record<string, unknown>> | undefined
): PathFillResult {
  let failure: string | undefined;

  const filled = pathTemplate.replace(PATH_PARAM_PATTERN, (_match, rawName: string) => {
    if (failure !== undefined) {
      return '';
    }
    const rawValue = pathParams?.[rawName];
    if (
      rawValue === undefined ||
      rawValue === null ||
      (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean')
    ) {
      failure = `Invalid input: path.${rawName}: missing required path parameter`;
      return '';
    }

    const stringValue = String(rawValue);
    if (stringValue.length === 0 || stringValue === '.' || stringValue === '..') {
      failure = `Invalid input: path.${rawName}: invalid path parameter value`;
      return '';
    }
    return encodeURIComponent(stringValue);
  });

  if (failure !== undefined) {
    return { ok: false, error: failure };
  }
  return { ok: true, path: filled };
}

export function createToolError(
  message: string,
  secrets: readonly string[] = []
): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: redact(message, secrets) }]
  };
}

export function createToolSuccess(
  data: unknown,
  status?: number,
  secrets: readonly string[] = []
): CallToolResult {
  const payload = data === undefined ? { status: status ?? 204 } : data;
  const serialized = JSON.stringify(payload, null, 2);
  const redactedText = redact(serialized, secrets);

  if (isPlainObject(payload)) {
    const structuredContent = JSON.parse(redactedText) as Record<string, unknown>;
    return {
      content: [{ type: 'text', text: redactedText }],
      structuredContent
    };
  }

  return {
    content: [{ type: 'text', text: redactedText }]
  };
}

export async function callOperation(
  client: McpHttpClient,
  operation: OperationCallTarget,
  rawInput: unknown,
  secrets: readonly string[] = []
): Promise<CallToolResult> {
  const input = rawInput === undefined ? {} : rawInput;
  const validationError = validateSchema(operation.inputSchema, input);
  if (validationError !== undefined) {
    return createToolError(validationError, secrets);
  }

  const inputRecord = isPlainObject(input) ? input : {};
  const pathParams = isPlainObject(inputRecord.path) ? inputRecord.path : undefined;
  const queryParams = isPlainObject(inputRecord.query) ? inputRecord.query : undefined;

  const filled = fillPathTemplate(operation.path, pathParams);
  if (!filled.ok) {
    return createToolError(filled.error, secrets);
  }

  const requestOptions: HttpRequestOptions = {
    method: operation.method,
    path: filled.path,
    ...(queryParams !== undefined ? { query: queryParams } : {}),
    ...(inputRecord.body !== undefined ? { body: inputRecord.body } : {})
  };

  try {
    const response = await client.request<unknown>(requestOptions);
    return createToolSuccess(response.data, response.status, secrets);
  } catch (err) {
    if (err instanceof McpHttpError) {
      return createToolError(err.message, secrets);
    }
    const detail = err instanceof Error ? err.message : String(err);
    return createToolError(detail, secrets);
  }
}
