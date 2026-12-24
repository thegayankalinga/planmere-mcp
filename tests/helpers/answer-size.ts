// FR-10, MC-AC27, MC-AC30, MC-AC32
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export function jsonChars(value: unknown): number {
  return JSON.stringify(value).length;
}

export function textChars(result: CallToolResult): number {
  let total = 0;
  for (const item of result.content) {
    if (item.type === 'text') {
      total += item.text.length;
    }
  }
  return total;
}

export function structuredChars(result: CallToolResult): number {
  if (result.structuredContent === undefined) {
    return 0;
  }
  return jsonChars(result.structuredContent);
}

export function answerChars(result: CallToolResult): number {
  return textChars(result) + structuredChars(result);
}
