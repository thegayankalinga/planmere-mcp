// FR-3.7.10
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  McpError,
  type GetPromptResult,
  type Prompt
} from '@modelcontextprotocol/sdk/types.js';
import { findPromptEntry, PROMPT_CATALOG, type PromptCatalogEntry } from './catalog.js';

function toMcpPrompt(entry: PromptCatalogEntry): Prompt {
  return {
    name: entry.name,
    title: entry.title,
    description: entry.description,
    ...(entry.arguments.length > 0
      ? {
          arguments: entry.arguments.map((arg) => ({
            name: arg.name,
            description: arg.description,
            required: arg.required
          }))
        }
      : {})
  };
}

function renderPrompt(
  entry: PromptCatalogEntry,
  args: Record<string, string> | undefined
): GetPromptResult {
  let text = entry.text;
  for (const arg of entry.arguments) {
    const raw = args?.[arg.name];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (arg.required && value.length === 0) {
      throw new McpError(ErrorCode.InvalidParams, `Missing required argument: ${arg.name}`);
    }
    if (value.length > 0) {
      text = text.replaceAll(`\${arguments.${arg.name}}`, () => value);
    }
  }

  return {
    description: entry.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text
        }
      }
    ]
  };
}

export function registerPromptHandlers(server: Server): void {
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: PROMPT_CATALOG.map(toMcpPrompt)
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const entry = findPromptEntry(name);
    if (!entry) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${name}`);
    }
    return renderPrompt(entry, args);
  });
}
