// FR-10, MC-AC31

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor ? descriptor.value : undefined;
}

function asText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

function refLabel(value: unknown): string {
  if (!isPlainRecord(value)) {
    return '';
  }
  const code = asText(getOwn(value, 'code'));
  if (code.length > 0) {
    return code;
  }
  return asText(getOwn(value, 'name'));
}

function formatDateRange(oldVal: unknown, newVal: unknown): string {
  const from = asText(oldVal) || '-';
  const to = asText(newVal) || '-';
  return `${from} -> ${to}`;
}

function formatMoveLine(move: unknown): string | undefined {
  if (!isPlainRecord(move)) {
    return undefined;
  }
  const label = refLabel(getOwn(move, 'item')) || 'item';
  const oldPS = getOwn(move, 'oldPlannedStart');
  const newPS = getOwn(move, 'newPlannedStart');
  const oldPF = getOwn(move, 'oldPlannedFinish');
  const newPF = getOwn(move, 'newPlannedFinish');
  const oldES = getOwn(move, 'oldExpectedStart');
  const newES = getOwn(move, 'newExpectedStart');
  const oldEF = getOwn(move, 'oldExpectedFinish');
  const newEF = getOwn(move, 'newExpectedFinish');

  const parts = [
    label,
    `start ${formatDateRange(oldPS, newPS)}`,
    `finish ${formatDateRange(oldPF, newPF)}`
  ];

  if (oldES !== oldPS || newES !== newPS) {
    parts.push(`expected start ${formatDateRange(oldES, newES)}`);
  }
  if (oldEF !== oldPF || newEF !== newPF) {
    parts.push(`expected finish ${formatDateRange(oldEF, newEF)}`);
  }
  return parts.join(' | ');
}

function formatWarningLine(warning: unknown): string | undefined {
  if (typeof warning === 'string' && warning.length > 0) {
    return `warning: ${warning}`;
  }
  if (!isPlainRecord(warning)) {
    return undefined;
  }
  const text = asText(getOwn(warning, 'text'));
  if (text.length > 0) {
    return `warning: ${text}`;
  }
  const code = asText(getOwn(warning, 'code'));
  return code.length > 0 ? `warning: ${code}` : undefined;
}

function formatQuestionLine(question: unknown): string | undefined {
  if (!isPlainRecord(question)) {
    return undefined;
  }
  const id = asText(getOwn(question, 'questionId'));
  const text = asText(getOwn(question, 'text'));
  const rawChoices = getOwn(question, 'choices');
  const choices = Array.isArray(rawChoices)
    ? rawChoices.map((c) => asText(c)).filter((c) => c.length > 0)
    : [];
  const prefix = id.length > 0 ? `question [${id}]:` : 'question:';
  const suffix = choices.length > 0 ? ` choices: ${choices.join(', ')}` : '';
  return `${prefix} ${text}${suffix}`.trimEnd();
}

export function formatPreviewShort(data: unknown): string | undefined {
  if (!isPlainRecord(data)) {
    return undefined;
  }
  const basedOnVersion = getOwn(data, 'basedOnVersion');
  const moves = getOwn(data, 'moves');
  const warnings = getOwn(data, 'warnings');
  const questions = getOwn(data, 'questions');
  if (
    typeof basedOnVersion !== 'number' ||
    !Array.isArray(moves) ||
    !Array.isArray(warnings) ||
    !Array.isArray(questions)
  ) {
    return undefined;
  }

  const statusChanges = Array.isArray(getOwn(data, 'statusChanges'))
    ? (getOwn(data, 'statusChanges') as unknown[])
    : [];
  const pinnedItems = Array.isArray(getOwn(data, 'pinnedItems'))
    ? (getOwn(data, 'pinnedItems') as unknown[])
    : [];
  const otherProjects = Array.isArray(getOwn(data, 'otherProjects'))
    ? (getOwn(data, 'otherProjects') as unknown[])
    : [];
  const projectDates = getOwn(data, 'projectDates');

  const headerParts = [`Preview: ${moves.length} moved`];
  if (statusChanges.length > 0) {
    headerParts.push(
      `${statusChanges.length} status ${statusChanges.length === 1 ? 'change' : 'changes'}`
    );
  }
  if (isPlainRecord(projectDates)) {
    const oldF = getOwn(projectDates, 'oldExpectedFinish') ?? getOwn(projectDates, 'oldPlannedFinish');
    const newF = getOwn(projectDates, 'newExpectedFinish') ?? getOwn(projectDates, 'newPlannedFinish');
    if (oldF !== newF && (oldF !== null || newF !== null)) {
      headerParts.push(`project finish ${formatDateRange(oldF, newF)}`);
    }
  }

  const lines: string[] = [headerParts.join(', ')];

  for (const move of moves) {
    const line = formatMoveLine(move);
    if (line !== undefined) {
      lines.push(line);
    }
  }
  for (const change of statusChanges) {
    if (!isPlainRecord(change)) continue;
    const label = refLabel(getOwn(change, 'item')) || 'item';
    const from = asText(getOwn(change, 'from')) || '-';
    const to = asText(getOwn(change, 'to')) || '-';
    lines.push(`status: ${label} ${from} -> ${to}`);
  }
  for (const pin of pinnedItems) {
    if (!isPlainRecord(pin)) continue;
    const label = refLabel(getOwn(pin, 'item')) || 'item';
    const pinned = asText(getOwn(pin, 'pinnedValue'));
    const withoutPin = asText(getOwn(pin, 'valueWithoutPin'));
    const rawChoices = getOwn(pin, 'choices');
    const choices = Array.isArray(rawChoices)
      ? rawChoices.map((c) => asText(c)).filter((c) => c.length > 0)
      : [];
    const choiceText = choices.length > 0 ? ` choices: ${choices.join(', ')}` : '';
    lines.push(`pin: ${label} pinned ${pinned} (without pin: ${withoutPin})${choiceText}`);
  }
  for (const other of otherProjects) {
    if (!isPlainRecord(other)) continue;
    const label = refLabel(getOwn(other, 'project')) || 'project';
    const oldF = getOwn(other, 'oldExpectedFinish') ?? getOwn(other, 'oldPlannedFinish');
    const newF = getOwn(other, 'newExpectedFinish') ?? getOwn(other, 'newPlannedFinish');
    lines.push(`other project: ${label} finish ${formatDateRange(oldF, newF)}`);
  }
  for (const warning of warnings) {
    const line = formatWarningLine(warning);
    if (line !== undefined) {
      lines.push(line);
    }
  }
  for (const question of questions) {
    const line = formatQuestionLine(question);
    if (line !== undefined) {
      lines.push(line);
    }
  }

  lines.push(`basedOnVersion: ${basedOnVersion} (send basedOnVersion and decisions to save)`);
  return lines.join('\n');
}
