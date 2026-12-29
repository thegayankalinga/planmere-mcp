// FR-3.7.10, RG03
import { RUNNER_GUIDE_AI_APPS_TEXT } from './runner-guide.js';

export interface PromptCatalogArgument {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

export interface PromptCatalogEntry {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly arguments: readonly PromptCatalogArgument[];
  readonly text: string;
}

export interface ManifestPromptEntry {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly string[];
  readonly text: string;
}

export const PROMPT_CATALOG: readonly PromptCatalogEntry[] = [
  {
    name: 'whats_due_this_week',
    title: "What's due this week",
    description: "What's due this week",
    arguments: [],
    text: 'Use the Planmere tools to find what is due this week (today to Sunday) in every workspace I belong to: features, tasks and milestones. Only read: do not create, change or delete anything. Put late items first, then group by workspace and project. For each item give its name, due date and status, and the person for tasks. End with one line that counts them.'
  },
  {
    name: 'weekly_status',
    title: 'Weekly status for a project',
    description: 'Weekly status for a project',
    arguments: [
      {
        name: 'project',
        description: 'Project code or name',
        required: true
      }
    ],
    text: 'Write a short weekly status for the Planmere project "${arguments.project}". Only read: do not create, change or delete anything. If no project or more than one project matches that code or name, ask me which one first. Cover: what was done in the last 7 days, what is due in the next 7 days, what is late or at risk and why, and the next release and milestone with their dates. Use short bullet points, under 200 words.'
  },
  {
    name: 'what_changed_since_yesterday',
    title: 'What changed since yesterday',
    description: 'What changed since yesterday',
    arguments: [],
    text: 'Tell me what changed in my Planmere workspaces in the last 24 hours. Only read: do not create, change or delete anything. Use what_changed for each project (since: 1), and read items only where you need more detail. Group by workspace and project, say who made each change, and mark changes made through MCP. Skip workspaces with no changes.'
  },
  {
    name: 'set_up_planmere_helper',
    title: 'Set up Planmere Helper',
    description: 'Set up Planmere Helper',
    arguments: [],
    text: RUNNER_GUIDE_AI_APPS_TEXT
  }
];

export function findPromptEntry(name: string): PromptCatalogEntry | undefined {
  return PROMPT_CATALOG.find((entry) => entry.name === name);
}

export function getManifestPrompts(): ManifestPromptEntry[] {
  return PROMPT_CATALOG.map((entry) => ({
    name: entry.name,
    description: entry.description,
    ...(entry.arguments.length > 0
      ? { arguments: entry.arguments.map((arg) => arg.name) }
      : {}),
    text: entry.text
  }));
}
