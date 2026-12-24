// FR-10.7, MC-AC29
export interface SpecHeading {
  readonly level: number;
  readonly title: string;
  readonly normalizedTitle: string;
  readonly start: number;
  readonly end: number;
  readonly content: string;
  readonly size: number;
  readonly occurrence: number;
  readonly totalWithSameTitle: number;
}

export function countLeadingSpaces(line: string): number {
  let i = 0;
  while (i < line.length && line.charAt(i) === ' ') i += 1;
  return i;
}

function trimTrailingNewlines(value: string): string {
  let end = value.length;
  while (end > 0 && (value.charAt(end - 1) === '\n' || value.charAt(end - 1) === '\r')) end -= 1;
  return value.slice(0, end);
}

export function parseFenceOpen(line: string): { char: '`' | '~'; len: number } | null {
  const lead = countLeadingSpaces(line);
  if (lead > 3) return null;
  const ch = line.charAt(lead);
  if (ch !== '`' && ch !== '~') return null;
  let end = lead;
  while (end < line.length && line.charAt(end) === ch) end += 1;
  const len = end - lead;
  if (len < 3) return null;
  const info = line.slice(end);
  if (ch === '`' && info.includes('`')) return null;
  return { char: ch, len };
}

export function isFenceClose(line: string, fenceChar: '`' | '~', fenceLen: number): boolean {
  const lead = countLeadingSpaces(line);
  if (lead > 3) return false;
  let end = lead;
  while (end < line.length && line.charAt(end) === fenceChar) end += 1;
  if (end - lead < fenceLen) return false;
  return line.slice(end).trim().length === 0;
}

function parseAtxHeading(line: string): { level: number; title: string } | null {
  const lead = countLeadingSpaces(line);
  if (lead > 3) return null;
  let end = lead;
  while (end < line.length && line.charAt(end) === '#') end += 1;
  const level = end - lead;
  if (level < 1 || level > 6) return null;
  if (end < line.length && line.charAt(end) !== ' ' && line.charAt(end) !== '\t') return null;

  let rest = line.slice(end).trim();
  if (rest.endsWith('#')) {
    let closeStart = rest.length;
    while (closeStart > 0 && rest.charAt(closeStart - 1) === '#') closeStart -= 1;
    if (closeStart === 0) {
      rest = '';
    } else {
      const before = rest.charAt(closeStart - 1);
      if (before === ' ' || before === '\t') rest = rest.slice(0, closeStart).trim();
    }
  }
  return rest.length > 0 ? { level, title: rest } : null;
}

export function parseMarkdownHeadings(text: string): SpecHeading[] {
  const rawHeadings: Array<{ level: number; title: string; normalizedTitle: string; start: number }> = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let offset = 0;

  while (offset < text.length) {
    let lineEnd = offset;
    while (lineEnd < text.length && text.charAt(lineEnd) !== '\n' && text.charAt(lineEnd) !== '\r') {
      lineEnd += 1;
    }
    const line = text.slice(offset, lineEnd);
    const nextOffset =
      lineEnd >= text.length
        ? lineEnd
        : text.charAt(lineEnd) === '\r' && text.charAt(lineEnd + 1) === '\n'
          ? lineEnd + 2
          : lineEnd + 1;

    if (fenceChar !== null) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        fenceChar = null;
        fenceLen = 0;
      }
      offset = nextOffset;
      continue;
    }

    const open = parseFenceOpen(line);
    if (open !== null) {
      fenceChar = open.char;
      fenceLen = open.len;
      offset = nextOffset;
      continue;
    }

    const heading = parseAtxHeading(line);
    if (heading !== null) {
      rawHeadings.push({
        level: heading.level,
        title: heading.title,
        normalizedTitle: heading.title.toLowerCase(),
        start: offset
      });
    }
    offset = nextOffset;
  }

  const totals = new Map<string, number>();
  for (const h of rawHeadings) totals.set(h.normalizedTitle, (totals.get(h.normalizedTitle) ?? 0) + 1);
  const seen = new Map<string, number>();

  return rawHeadings.map((h, idx) => {
    let end = text.length;
    for (let j = idx + 1; j < rawHeadings.length; j += 1) {
      const next = rawHeadings[j];
      if (next && next.level <= h.level) {
        end = next.start;
        break;
      }
    }
    const content = trimTrailingNewlines(text.slice(h.start, end));
    const occurrence = (seen.get(h.normalizedTitle) ?? 0) + 1;
    seen.set(h.normalizedTitle, occurrence);
    return {
      level: h.level,
      title: h.title,
      normalizedTitle: h.normalizedTitle,
      start: h.start,
      end,
      content,
      size: content.length,
      occurrence,
      totalWithSameTitle: totals.get(h.normalizedTitle) ?? 1
    };
  });
}
