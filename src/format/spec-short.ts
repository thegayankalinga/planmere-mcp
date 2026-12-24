// FR-10.7, MC-AC29, MC-AC31
import { parseMarkdownHeadings } from './spec-headings.js';

export { parseMarkdownHeadings, type SpecHeading } from './spec-headings.js';

export const SPEC_PART_VALUES = ['goal', 'criteria', 'requirements', 'references'] as const;
export type SpecPart = (typeof SPEC_PART_VALUES)[number];
export const SPEC_CUT_LIMIT = 4_000;

export const SPEC_TOOL_SCHEMA_EXTRAS = {
  part: { type: 'string', enum: [...SPEC_PART_VALUES] },
  section: { type: 'string' },
  number: { type: 'integer' },
  find: { type: 'string' }
} as const;

export interface SpecQuery {
  readonly part?: SpecPart | undefined;
  readonly section?: string | undefined;
  readonly number?: number | undefined;
  readonly find?: string | undefined;
}

export type SpecQueryExtractResult =
  | { readonly ok: true; readonly query: SpecQuery; readonly input: unknown }
  | { readonly ok: false; readonly error: string };

export type SpecFormatResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor ? descriptor.value : undefined;
}

function isSpecPart(value: unknown): value is SpecPart {
  return typeof value === 'string' && (SPEC_PART_VALUES as readonly string[]).includes(value);
}

export function extractSpecQuery(rawInput: unknown): SpecQueryExtractResult {
  if (!isPlainRecord(rawInput)) return { ok: true, query: {}, input: rawInput };
  const rawPart = getOwn(rawInput, 'part');
  const rawSection = getOwn(rawInput, 'section');
  const rawNumber = getOwn(rawInput, 'number');
  const rawFind = getOwn(rawInput, 'find');
  if (rawPart === undefined && rawSection === undefined && rawNumber === undefined && rawFind === undefined) {
    return { ok: true, query: {}, input: rawInput };
  }

  let find: string | undefined;
  if (rawFind !== undefined) {
    if (typeof rawFind !== 'string' || rawFind.trim().length < 3) {
      return { ok: false, error: 'Invalid input: find: must be a string with at least 3 characters' };
    }
    find = rawFind.trim();
  }

  let part: SpecPart | undefined;
  if (rawPart !== undefined) {
    if (!isSpecPart(rawPart)) {
      return { ok: false, error: `Invalid input: part: must be one of ${SPEC_PART_VALUES.join(', ')}` };
    }
    part = rawPart;
  }

  let section: string | undefined;
  if (rawSection !== undefined) {
    if (typeof rawSection !== 'string' || rawSection.trim().length === 0) {
      return { ok: false, error: 'Invalid input: section: must be a non-empty string' };
    }
    section = rawSection.trim();
  }

  let num: number | undefined;
  if (rawNumber !== undefined) {
    if (typeof rawNumber !== 'number' || !Number.isSafeInteger(rawNumber) || rawNumber < 1) {
      return { ok: false, error: 'Invalid input: number: must be a positive integer' };
    }
    num = rawNumber;
  }

  if (find !== undefined && (section !== undefined || num !== undefined)) {
    return { ok: false, error: 'Invalid input: find cannot be used with section or number.' };
  }
  if (find !== undefined && part === 'references') {
    return { ok: false, error: 'Invalid input: find is only supported for goal, criteria, and requirements.' };
  }
  if (section !== undefined && part === undefined) {
    return { ok: false, error: 'Invalid input: section requires part ("criteria" or "requirements")' };
  }
  if (section !== undefined && (part === 'goal' || part === 'references')) {
    return { ok: false, error: 'Invalid input: section is only supported for criteria and requirements' };
  }
  if (num !== undefined && section === undefined) {
    return { ok: false, error: 'Invalid input: number requires section' };
  }

  const rest: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(rawInput)) {
    if (key !== 'part' && key !== 'section' && key !== 'number' && key !== 'find') rest[key] = entry;
  }
  return { ok: true, query: { part, section, number: num, find }, input: rest };
}

function formatReferencesLines(rawRefs: unknown[]): string[] {
  const lines: string[] = [];
  for (const ref of rawRefs) {
    if (!isPlainRecord(ref)) continue;
    const url = typeof getOwn(ref, 'url') === 'string' ? (getOwn(ref, 'url') as string) : '';
    const title = typeof getOwn(ref, 'title') === 'string' ? (getOwn(ref, 'title') as string) : '';
    if (url) lines.push(title ? `- ${title} (${url})` : `- ${url}`);
  }
  return lines;
}

function formatPartOutlineOrCut(part: 'criteria' | 'requirements', text: string): string {
  if (text.length <= SPEC_CUT_LIMIT) return `${part} (${text.length} chars):\n${text}`;
  const headings = parseMarkdownHeadings(text);
  if (headings.length === 0) {
    return [
      `${part} (${text.length} chars):`,
      text.slice(0, SPEC_CUT_LIMIT),
      `Cut: showing first ${SPEC_CUT_LIMIT} of ${text.length} chars. Use part: "${part}" with detail: "full" to read all.`
    ].join('\n');
  }
  const lines = [`${part} (${text.length} chars, ${headings.length} headings):`];
  for (const h of headings) {
    const dup = h.totalWithSameTitle > 1 ? ` [${h.occurrence}]` : '';
    lines.push(`${'#'.repeat(h.level)} ${h.title}${dup} (${h.size} chars)`);
  }
  lines.push(
    `Use part: "${part}", section: "<heading>" to read one, or part: "${part}" with detail: "full" to read all.`
  );
  return lines.join('\n');
}

function formatSectionLookup(
  part: 'criteria' | 'requirements',
  text: string,
  section: string,
  requestedNumber?: number
): SpecFormatResult {
  const headings = parseMarkdownHeadings(text);
  const matches = headings.filter((h) => h.normalizedTitle === section.toLowerCase());
  if (matches.length === 0) {
    const available =
      headings.length === 0
        ? `No headings found in ${part}.`
        : `Headings in ${part}: ${headings.map((h) => h.title).join(', ')}.`;
    return { ok: false, error: `No heading matching "${section}" in ${part}. ${available}` };
  }
  if (matches.length > 1 && requestedNumber === undefined) {
    const lines = [`${matches.length} headings match "${section}" in ${part}:`];
    for (const h of matches) lines.push(`${h.occurrence}. ${'#'.repeat(h.level)} ${h.title} (${h.size} chars)`);
    const sampleTitle = matches[0]?.title ?? section;
    lines.push(`Pass number to pick one, e.g. part: "${part}", section: "${sampleTitle}", number: 2.`);
    return { ok: false, error: lines.join('\n') };
  }
  const target = matches[requestedNumber !== undefined ? requestedNumber - 1 : 0];
  if (!target) {
    return { ok: false, error: `Heading "${section}" #${requestedNumber} not found in ${part} (found ${matches.length}).` };
  }
  const suffix = target.totalWithSameTitle > 1 ? ` #${target.occurrence}` : '';
  return { ok: true, text: `${part} > ${target.title}${suffix} (${target.size} chars):\n${target.content}` };
}

function isFeatureSpec(data: unknown): data is Record<string, unknown> {
  return (
    isPlainRecord(data) &&
    typeof getOwn(data, 'goal') === 'string' &&
    typeof getOwn(data, 'criteria') === 'string' &&
    typeof getOwn(data, 'requirements') === 'string' &&
    Array.isArray(getOwn(data, 'references'))
  );
}

function formatSinglePart(
  part: SpecPart,
  goal: string,
  criteria: string,
  requirements: string,
  references: unknown[]
): string {
  if (part === 'references') {
    const refLines = formatReferencesLines(references);
    return refLines.length > 0 ? `references (${refLines.length}):\n${refLines.join('\n')}` : 'references is empty.';
  }
  const text = part === 'goal' ? goal : part === 'criteria' ? criteria : requirements;
  return text.length > 0 ? `${part} (${text.length} chars):\n${text}` : `${part} is empty.`;
}

export function formatSpecShort(
  data: unknown,
  query: SpecQuery = {},
  detail: 'short' | 'full' = 'short'
): SpecFormatResult | undefined {
  if (!isFeatureSpec(data)) return undefined;
  const goal = getOwn(data, 'goal') as string;
  const criteria = getOwn(data, 'criteria') as string;
  const requirements = getOwn(data, 'requirements') as string;
  const references = getOwn(data, 'references') as unknown[];

  if (detail === 'full') {
    return query.part ? { ok: true, text: formatSinglePart(query.part, goal, criteria, requirements, references) } : undefined;
  }
  if (query.part === 'goal' || query.part === 'references') {
    return { ok: true, text: formatSinglePart(query.part, goal, criteria, requirements, references) };
  }
  if (query.part === 'criteria' || query.part === 'requirements') {
    const text = query.part === 'criteria' ? criteria : requirements;
    if (query.section !== undefined) return formatSectionLookup(query.part, text, query.section, query.number);
    return { ok: true, text: text.length === 0 ? `${query.part} is empty.` : formatPartOutlineOrCut(query.part, text) };
  }

  const blocks: string[] = [];
  const omitted: string[] = [];
  let emptyCount = 0;

  if (goal.length > 0) blocks.push(`goal (${goal.length} chars):\n${goal}`);
  else emptyCount += 1;
  if (criteria.length > 0) blocks.push(formatPartOutlineOrCut('criteria', criteria));
  else emptyCount += 1;
  if (requirements.length > 0) blocks.push(formatPartOutlineOrCut('requirements', requirements));
  else emptyCount += 1;
  const refLines = formatReferencesLines(references);
  if (refLines.length > 0) blocks.push(`references (${refLines.length}):\n${refLines.join('\n')}`);
  else emptyCount += 1;

  const criteriaTotal = getOwn(data, 'criteriaTotal');
  const criteriaMet = getOwn(data, 'criteriaMet');
  if (typeof criteriaTotal === 'number' && criteriaTotal > 0 && typeof criteriaMet === 'number') {
    blocks.push(`criteria progress: ${criteriaMet}/${criteriaTotal} met`);
  }
  const moduleProgress = getOwn(data, 'moduleProgress');
  if (Array.isArray(moduleProgress) && moduleProgress.length > 0) {
    const items = moduleProgress
      .filter(isPlainRecord)
      .map((m) => `${String(getOwn(m, 'name') ?? '')}: ${String(getOwn(m, 'met') ?? 0)}/${String(getOwn(m, 'total') ?? 0)}`)
      .filter(Boolean);
    if (items.length > 0) blocks.push(`modules: ${items.join(', ')}`);
  }

  if (getOwn(data, 'versions') !== undefined) omitted.push('versions');
  if (getOwn(data, 'updatedBy') !== null && getOwn(data, 'updatedBy') !== undefined) omitted.push('IDs');
  if (emptyCount > 0) omitted.push(`${emptyCount} empty`);

  if (blocks.length === 0) blocks.push('Spec is empty.');
  if (omitted.length > 0) blocks.push(`Left out: ${omitted.join(', ')}. Use detail: "full" for the full answer.`);
  return { ok: true, text: blocks.join('\n\n') };
}
