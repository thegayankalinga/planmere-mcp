// FR-10.13
export interface ParsedTaskStep {
  readonly index: number;
  readonly line: number;
  readonly lineText: string;
  readonly checked: boolean;
  readonly text: string;
}

function trimStartSpacesTabs(line: string): string {
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    i += 1;
  }
  return line.slice(i);
}

function isOnlySpacesTabs(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== ' ' && value[i] !== '\t') return false;
  }
  return true;
}

function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

function updateFenceState(
  line: string,
  state: { char: string; length: number }
): boolean {
  const trimmed = trimStartSpacesTabs(line);
  if (trimmed.length < 3) return false;
  const marker = trimmed[0];
  if (marker !== '`' && marker !== '~') return false;

  let run = 0;
  while (run < trimmed.length && trimmed[run] === marker) {
    run += 1;
  }
  if (run < 3) return false;

  if (state.char === '') {
    if (marker === '`' && trimmed.slice(run).includes('`')) {
      return false;
    }
    state.char = marker;
    state.length = run;
    return true;
  }

  if (marker === state.char && run >= state.length && isOnlySpacesTabs(trimmed.slice(run))) {
    state.char = '';
    state.length = 0;
    return true;
  }

  return false;
}

function tryParseChecklistLine(
  line: string
): { readonly checked: boolean; readonly text: string } | undefined {
  let indent = 0;
  while (indent < line.length && (line[indent] === ' ' || line[indent] === '\t')) {
    indent += 1;
  }
  const rest = line.slice(indent);
  if (rest.startsWith('- [ ] ')) {
    return { checked: false, text: line.slice(indent + 6) };
  }
  if (rest.startsWith('- [x] ') || rest.startsWith('- [X] ')) {
    return { checked: true, text: line.slice(indent + 6) };
  }
  return undefined;
}

export function parseTaskSteps(notes: string | null | undefined): ParsedTaskStep[] {
  if (!notes) return [];
  const rawLines = notes.split('\n');
  const steps: ParsedTaskStep[] = [];
  const fence = { char: '', length: 0 };

  for (let i = 0; i < rawLines.length; i += 1) {
    const stripped = stripTrailingCr(rawLines[i] ?? '');
    if (updateFenceState(stripped, fence) || fence.char !== '') {
      continue;
    }
    const parsed = tryParseChecklistLine(stripped);
    if (!parsed) continue;
    steps.push({
      index: steps.length + 1,
      line: i + 1,
      lineText: stripped,
      checked: parsed.checked,
      text: parsed.text
    });
  }
  return steps;
}

const DIGITS_ONLY_RE = /^\d+$/;

export function resolveStepSelector(
  steps: readonly ParsedTaskStep[],
  rawSelector: string
):
  | { readonly ok: true; readonly step: ParsedTaskStep }
  | { readonly ok: false; readonly matchCount: number } {
  const trimmed = rawSelector.trim();
  if (DIGITS_ONLY_RE.test(trimmed)) {
    const num = Number.parseInt(trimmed, 10);
    if (num >= 1 && num <= steps.length) {
      const picked = steps[num - 1];
      if (picked) return { ok: true, step: picked };
    }
  }

  const needle = trimmed.toLowerCase();
  const matches = steps.filter((s) => s.text.toLowerCase().includes(needle));
  if (matches.length === 1 && matches[0]) {
    return { ok: true, step: matches[0] };
  }
  return { ok: false, matchCount: matches.length };
}

export function formatStepList(steps: readonly ParsedTaskStep[]): string {
  return steps.map((s) => `${s.index}. [${s.checked ? 'x' : ' '}] ${s.text.trim()}`).join('\n');
}

export function formatTickStepShort(params: {
  readonly code: string;
  readonly done: boolean;
  readonly stepText: string;
  readonly total: number;
  readonly doneCount: number;
  readonly nextStepText: string | undefined;
  readonly taskStatus: string | undefined;
}): string {
  const action = params.done ? 'ticked' : 'unticked';
  const label = params.stepText.trim();
  const base = `${params.code}: ${action} "${label}". ${params.doneCount} of ${params.total}.`;
  if (params.total > 0 && params.doneCount >= params.total) {
    const isOpen = params.taskStatus !== 'done' && params.taskStatus !== 'cancelled';
    return isOpen ? `${base} The task is still open.` : base;
  }
  if (params.nextStepText !== undefined) {
    return `${base} Next: ${params.nextStepText.trim()}`;
  }
  return base;
}
