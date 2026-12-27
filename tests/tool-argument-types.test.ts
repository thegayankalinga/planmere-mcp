// FR-4.5, FR-10.11
import { describe, expect, it } from 'vitest';

import { buildEverydayTools } from '../src/tools/everyday.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { loadContractEverydayOps } from './helpers/contract-tools.js';

const tools = [
  ...buildEverydayTools(loadContractEverydayOps()),
  FIND_OPERATIONS_TOOL,
  DESCRIBE_OPERATION_TOOL,
  RUN_OPERATION_TOOL
];

describe('Every tool argument says what it is (an AI app sends an untyped object as text)', () => {
  it('FR_4_5_every_top_level_argument_of_every_tool_has_a_type', () => {
    const untyped = tools.flatMap((tool) =>
      Object.entries(tool.inputSchema.properties ?? {})
        .filter(([, schema]) => (schema as { type?: unknown }).type === undefined)
        .map(([name]) => `${tool.name}.${name}`)
    );
    expect(untyped).toEqual([]);
  });

  it('FR_4_5_body_and_query_are_objects', () => {
    const wrong = tools.flatMap((tool) =>
      ['body', 'query']
        .filter((name) => tool.inputSchema.properties?.[name] !== undefined)
        .filter((name) => (tool.inputSchema.properties?.[name] as { type?: unknown }).type !== 'object')
        .map((name) => `${tool.name}.${name}`)
    );
    expect(wrong).toEqual([]);
    expect(tools.some((tool) => tool.inputSchema.properties?.body !== undefined)).toBe(true);
  });
});
