// FR-10.7, MC-AC34
import {
  countLeadingSpaces, isFenceClose, parseFenceOpen, parseMarkdownHeadings, type SpecHeading
} from './spec-headings.js';

export const FIND_SPEC_PARTS = ['goal', 'criteria', 'requirements'] as const;
export type FindSpecPart = (typeof FIND_SPEC_PARTS)[number];
export const MAX_FIND_PLACES = 5;
export const MAX_FIND_CHARS = 1_500;
export const MAX_EMPTY_HEADINGS = 20;

export interface SpecFindOptions {
  readonly find: string;
  readonly part?: FindSpecPart | undefined;
  readonly featureLine?: string | undefined;
  readonly featureError?: string | undefined;
}

export type SpecFindResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string };

interface LineSpan {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly inFence: boolean;
  readonly isFenceDelim: boolean;
}

interface FindPlace {
  readonly part: FindSpecPart;
  readonly label: string;
  readonly snippet: string;
  readonly blockSnippet: string;
  readonly lineSnippet: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value;
}

function isBlankLine(line: string): boolean { return line.trim().length === 0; }
function isTableRow(line: string): boolean { const t = line.trim(); return t.startsWith('|') && t.length > 1; }

function isAtxHeading(line: string): boolean {
  const lead = countLeadingSpaces(line);
  if (lead > 3) return false;
  let end = lead;
  while (end < line.length && line.charAt(end) === '#') end += 1;
  const level = end - lead;
  return level >= 1 && level <= 6 && (end === line.length || line.charAt(end) === ' ' || line.charAt(end) === '\t');
}

function getListMarkerIndent(line: string): number {
  const lead = countLeadingSpaces(line);
  if (lead >= line.length) return -1;
  const ch = line.charAt(lead);
  if ((ch === '-' || ch === '*' || ch === '+') && line.charAt(lead + 1) === ' ') return lead;
  let pos = lead;
  while (pos < line.length && line.charAt(pos) >= '0' && line.charAt(pos) <= '9') pos += 1;
  if (pos > lead && pos < line.length && (line.charAt(pos) === '.' || line.charAt(pos) === ')') && line.charAt(pos + 1) === ' ') {
    return lead;
  }
  return -1;
}

function parseLines(text: string): LineSpan[] {
  const lines: LineSpan[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let offset = 0;

  while (offset < text.length) {
    let lineEnd = offset;
    while (lineEnd < text.length && text.charAt(lineEnd) !== '\n' && text.charAt(lineEnd) !== '\r') {
      lineEnd += 1;
    }
    const lineText = text.slice(offset, lineEnd);
    let inFence = false;
    let isFenceDelim = false;

    if (fenceChar !== null) {
      if (isFenceClose(lineText, fenceChar, fenceLen)) {
        isFenceDelim = true;
        fenceChar = null;
        fenceLen = 0;
      } else {
        inFence = true;
      }
    } else {
      const open = parseFenceOpen(lineText);
      if (open !== null) {
        isFenceDelim = true;
        fenceChar = open.char;
        fenceLen = open.len;
      }
    }

    lines.push({ index: lines.length, start: offset, end: lineEnd, text: lineText, inFence, isFenceDelim });
    offset =
      lineEnd >= text.length
        ? lineEnd
        : text.charAt(lineEnd) === '\r' && text.charAt(lineEnd + 1) === '\n'
          ? lineEnd + 2
          : lineEnd + 1;
  }
  return lines;
}

function isPlainParagraphLine(line: LineSpan): boolean {
  return (
    !isBlankLine(line.text) &&
    !line.inFence &&
    !line.isFenceDelim &&
    !isAtxHeading(line.text) &&
    !isTableRow(line.text) &&
    getListMarkerIndent(line.text) === -1
  );
}

function findEnclosingBlock(lines: readonly LineSpan[], matchIdx: number): [number, number] {
  const line = lines[matchIdx] as LineSpan;
  if (isBlankLine(line.text) || line.inFence || line.isFenceDelim || isAtxHeading(line.text) || isTableRow(line.text)) {
    return [matchIdx, matchIdx];
  }

  const markerIndent = getListMarkerIndent(line.text);
  if (markerIndent >= 0) {
    let end = matchIdx;
    while (end + 1 < lines.length) {
      const next = lines[end + 1] as LineSpan;
      if (isBlankLine(next.text) || next.inFence || next.isFenceDelim || isAtxHeading(next.text) || isTableRow(next.text)) break;
      const nextMarker = getListMarkerIndent(next.text);
      if (nextMarker >= 0 && nextMarker <= markerIndent) break;
      if (nextMarker === -1 && countLeadingSpaces(next.text) <= markerIndent) break;
      end += 1;
    }
    return [matchIdx, end];
  }

  let back = matchIdx;
  while (back > 0 && isPlainParagraphLine(lines[back - 1] as LineSpan)) back -= 1;
  if (back > 0) {
    const prev = lines[back - 1] as LineSpan;
    const prevIndent = getListMarkerIndent(prev.text);
    if (prevIndent >= 0 && countLeadingSpaces(line.text) > prevIndent) {
      return findEnclosingBlock(lines, back - 1);
    }
  }

  let end = matchIdx;
  while (end + 1 < lines.length && isPlainParagraphLine(lines[end + 1] as LineSpan)) end += 1;
  return [back, end];
}

function findMatchingLineIndexes(text: string, lines: readonly LineSpan[], needleLower: string): number[] {
  const hits: number[] = [];
  if (!needleLower.includes('\n') && !needleLower.includes('\r')) {
    for (const line of lines) {
      if (line.text.toLowerCase().includes(needleLower)) hits.push(line.index);
    }
    return hits;
  }

  const lowered = text.toLowerCase();
  let from = 0;
  while (from <= lowered.length - needleLower.length) {
    const idx = lowered.indexOf(needleLower, from);
    if (idx === -1) break;
    const hitLine = lines.find((l) => idx >= l.start && idx <= l.end) ?? lines[0];
    if (hitLine && hits[hits.length - 1] !== hitLine.index) hits.push(hitLine.index);
    from = idx + 1;
  }
  return hits;
}

function headingPathAt(headings: readonly SpecHeading[], offset: number): string[] {
  const stack: SpecHeading[] = [];
  for (const h of headings) {
    if (h.start > offset) break;
    while (stack.length > 0 && (stack[stack.length - 1] as SpecHeading).level >= h.level) stack.pop();
    stack.push(h);
  }
  return stack.map((h) => {
    const dup = h.totalWithSameTitle > 1 ? ` [${h.occurrence}]` : '';
    return `${'#'.repeat(h.level)} ${h.title}${dup}`;
  });
}

function collectPlacesForPart(part: FindSpecPart, text: string, needleLower: string): FindPlace[] {
  if (text.length === 0) return [];
  const lines = parseLines(text);
  const hitIndexes = findMatchingLineIndexes(text, lines, needleLower);
  if (hitIndexes.length === 0) return [];

  const headings = parseMarkdownHeadings(text);
  const seenBlocks = new Set<string>();
  const places: FindPlace[] = [];

  for (const hitIdx of hitIndexes) {
    const [blockStart, blockEnd] = findEnclosingBlock(lines, hitIdx);
    const key = `${blockStart}:${blockEnd}`;
    if (seenBlocks.has(key)) continue;
    seenBlocks.add(key);
    const fromIdx = Math.max(0, blockStart - 1);
    const toIdx = Math.min(lines.length - 1, blockEnd + 1);
    const bs = lines[blockStart] as LineSpan;
    const be = lines[blockEnd] as LineSpan;
    const hs = lines[hitIdx] as LineSpan;
    const path = headingPathAt(headings, bs.start);
    places.push({
      part,
      label: path.length > 0 ? `${part} > ${path.join(' > ')}` : part,
      snippet: text.slice((lines[fromIdx] as LineSpan).start, (lines[toIdx] as LineSpan).end),
      blockSnippet: text.slice(bs.start, be.end),
      lineSnippet: text.slice(hs.start, hs.end)
    });
  }
  return places;
}

function formatOverflowLine(total: number, shownCount: number, remaining: readonly FindPlace[], maxLen: number): string {
  const uniqueLabels = [...new Set(remaining.map((p) => p.label))];
  const prefix = `Found ${total} places (showing ${shownCount}). Also under: `;
  const full = `${prefix}${uniqueLabels.join(', ')}.`;
  if (full.length <= maxLen || maxLen <= prefix.length + 5) return full;
  const picked: string[] = [];
  for (const label of uniqueLabels) {
    if (`${prefix}${[...picked, label].join(', ')}, ...`.length > maxLen) break;
    picked.push(label);
  }
  return picked.length > 0 ? `${prefix}${picked.join(', ')}, ...` : `Found ${total} places (showing ${shownCount}).`;
}

export function formatFeatureOneLine(data: unknown): string | undefined {
  if (!isPlainRecord(data)) return undefined;
  const s = (k: string) => (typeof getOwn(data, k) === 'string' ? (getOwn(data, k) as string) : '');
  const exp = s('expectedFinish');
  const parts = [s('code'), s('status'), s('name'), exp ? `expected ${exp}` : ''].filter(Boolean);
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

function formatNoMatches(header: string, find: string, parts: readonly FindSpecPart[], spec: Record<string, unknown>): string {
  const allHeadings: string[] = [];
  for (const p of parts) {
    const raw = getOwn(spec, p);
    for (const h of parseMarkdownHeadings(typeof raw === 'string' ? raw : '')) {
      allHeadings.push(`${p}: ${'#'.repeat(h.level)} ${h.title}${h.totalWithSameTitle > 1 ? ` [${h.occurrence}]` : ''}`);
    }
  }
  const lines = [`No matches for "${find}" in ${parts.join(', ')}.`];
  if (allHeadings.length === 0) lines.push(`No headings in ${parts.join(', ')}.`);
  else {
    const shown = allHeadings.slice(0, MAX_EMPTY_HEADINGS);
    lines.push(`Headings (${allHeadings.length > MAX_EMPTY_HEADINGS ? `${shown.length} of ${allHeadings.length}` : `${shown.length}`}):`, ...shown);
  }
  return [header, lines.join('\n')].filter(Boolean).join('\n\n');
}

export function formatSpecFind(data: unknown, options: SpecFindOptions): SpecFindResult {
  if (!isPlainRecord(data)) return { ok: false, error: 'Invalid spec response from API.' };
  const parts: readonly FindSpecPart[] = options.part ? [options.part] : FIND_SPEC_PARTS;
  const header = options.featureLine ?? (options.featureError ? `Feature line unavailable (${options.featureError}).` : '');
  const needleLower = options.find.toLowerCase();

  const places: FindPlace[] = [];
  for (const p of parts) {
    const raw = getOwn(data, p);
    if (typeof raw === 'string') places.push(...collectPlacesForPart(p, raw, needleLower));
  }

  if (places.length === 0) {
    return { ok: true, text: formatNoMatches(header, options.find, parts, data) };
  }

  const limit = Math.min(MAX_FIND_PLACES, places.length);
  const renderedPlaces: string[] = [];
  let bodyLen = header.length;

  for (let i = 0; i < limit; i += 1) {
    const place = places[i] as FindPlace;
    const sepLen = renderedPlaces.length === 0 ? (header ? 2 : 0) : 5;
    const remaining = places.slice(i + 1);
    const reserve = remaining.length > 0 ? 2 + formatOverflowLine(places.length, i + 1, remaining, MAX_FIND_CHARS).length : 0;

    let entry = `${place.label}\n${place.snippet}`;
    if (renderedPlaces.length === 0 && bodyLen + sepLen + entry.length + reserve > MAX_FIND_CHARS) {
      entry = `${place.label}\n${place.blockSnippet}`;
      if (bodyLen + sepLen + entry.length + reserve > MAX_FIND_CHARS) {
        entry = `${place.label}\n${place.lineSnippet}`;
      }
    }

    if (renderedPlaces.length > 0 && bodyLen + sepLen + entry.length + reserve > MAX_FIND_CHARS) break;
    renderedPlaces.push(entry);
    bodyLen += sepLen + entry.length;
  }

  const sections: string[] = [];
  if (header) sections.push(header);
  sections.push(renderedPlaces.join('\n---\n'));
  const baseText = sections.join('\n\n');

  if (renderedPlaces.length < places.length) {
    const budgetForOverflow = Math.max(0, MAX_FIND_CHARS - baseText.length - 2);
    const overflow = formatOverflowLine(places.length, renderedPlaces.length, places.slice(renderedPlaces.length), budgetForOverflow);
    return { ok: true, text: `${baseText}\n\n${overflow}` };
  }
  return { ok: true, text: baseText };
}
