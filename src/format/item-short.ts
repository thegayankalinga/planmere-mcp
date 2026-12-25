// FR-10, MC-AC31

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SAVE_SKIP_BODY_KEYS = new Set([
  'to', 'tracks', 'basedOnVersion', 'decisions', 'dryRun', 'id', 'version', 'versions'
]);
const HEADER_KEYS = new Set(['code', 'status', 'name']);

export interface ItemFormatContext {
  readonly method?: string | undefined;
  readonly body?: unknown;
  readonly operationId?: string | undefined;
}

interface OmittedCounts {
  allowedActions: boolean;
  hasIds: boolean;
  hasVersions: boolean;
  emptyCount: number;
  falseCount: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor ? descriptor.value : undefined;
}

function isIdKey(key: string): boolean {
  return key === 'id' || key === 'ids' || /[a-z0-9]Id$/.test(key) || /[a-z0-9]Ids$/.test(key);
}

function isVersionKey(key: string): boolean {
  return key === 'version' || key === 'versions';
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function formatRefValue(value: Record<string, unknown>): string | undefined {
  if ('displayName' in value && typeof getOwn(value, 'displayName') === 'string') {
    return asText(getOwn(value, 'displayName'));
  }
  if ('release' in value && isPlainRecord(getOwn(value, 'release'))) {
    const rel = getOwn(value, 'release') as Record<string, unknown>;
    const name = asText(getOwn(rel, 'name'));
    const code = asText(getOwn(rel, 'code'));
    const source = asText(getOwn(value, 'source'));
    const base = name && code ? `${name} (${code})` : name || code;
    return base ? (source && source !== 'direct' ? `${base}, ${source}` : base) : undefined;
  }
  if ('colour' in value && ('firstReason' in value || Object.keys(value).length === 1)) {
    const colour = asText(getOwn(value, 'colour'));
    const reason = asText(getOwn(value, 'firstReason'));
    if (colour === 'none' && !reason) return undefined;
    return reason ? `${colour} - ${reason}` : colour;
  }
  if ('url' in value && typeof getOwn(value, 'url') === 'string') {
    const url = asText(getOwn(value, 'url'));
    const title = asText(getOwn(value, 'title'));
    return title ? `${title} (${url})` : url;
  }
  if ('kind' in value && ('code' in value || 'name' in value)) {
    const code = asText(getOwn(value, 'code'));
    const name = asText(getOwn(value, 'name'));
    return code && name ? `${code} ${name}` : code || name || undefined;
  }
  return undefined;
}

function formatWarningLines(rawWarnings: unknown): string[] {
  if (!Array.isArray(rawWarnings) || rawWarnings.length === 0) return [];
  const lines: string[] = [];
  for (const warning of rawWarnings) {
    if (typeof warning === 'string' && warning.length > 0) lines.push(`warning: ${warning}`);
    else if (isPlainRecord(warning)) {
      const text = asText(getOwn(warning, 'text')) || asText(getOwn(warning, 'code'));
      if (text) lines.push(`warning: ${text}`);
    }
  }
  return lines;
}

function formatWaitingLines(rawWaiting: unknown): string[] {
  if (!Array.isArray(rawWaiting) || rawWaiting.length === 0) return [];
  const lines: string[] = [];
  for (const entry of rawWaiting) {
    if (typeof entry === 'string' && entry.length > 0) {
      lines.push(`waiting: ${entry}`);
      continue;
    }
    if (!isPlainRecord(entry)) continue;
    const item = getOwn(entry, 'item');
    const code = isPlainRecord(item) ? asText(getOwn(item, 'code')) : '';
    const detail = asText(getOwn(entry, 'text'))
      || [code, asText(getOwn(entry, 'trackName')), asText(getOwn(entry, 'reasonKind'))].filter(Boolean).join(' ');
    if (detail) lines.push(`waiting: ${detail}`);
  }
  return lines;
}

function formatLinkCodes(rawLinks: unknown, direction: 'in' | 'out'): string | undefined {
  if (!Array.isArray(rawLinks) || rawLinks.length === 0) return undefined;
  const labels: string[] = [];
  for (const link of rawLinks) {
    if (!isPlainRecord(link)) continue;
    const target = getOwn(link, direction === 'in' ? 'from' : 'to');
    const code = isPlainRecord(target) ? asText(getOwn(target, 'code')) || asText(getOwn(target, 'name')) : '';
    if (!code) continue;
    const type = asText(getOwn(link, 'type'));
    const lag = getOwn(link, 'lagDays');
    const lagText = typeof lag === 'number' && lag !== 0 ? ` ${lag > 0 ? '+' : ''}${lag}d` : '';
    labels.push(type ? `${code} (${type}${lagText})` : code);
  }
  return labels.length > 0 ? `links ${direction}: ${labels.join(', ')}` : undefined;
}

function formatTrackLines(rawTracks: unknown, omitted: OmittedCounts): string[] {
  if (!Array.isArray(rawTracks) || rawTracks.length === 0) return [];
  const lines: string[] = ['tracks:'];
  for (const track of rawTracks) {
    if (!isPlainRecord(track)) continue;
    omitted.hasIds = true;
    omitted.hasVersions = true;
    const person = getOwn(track, 'person');
    const parts = [
      asText(getOwn(track, 'trackName')) || asText(getOwn(track, 'name')),
      asText(getOwn(track, 'level')),
      isPlainRecord(person) ? asText(getOwn(person, 'name')) : ''
    ];
    const blockedNote = asText(getOwn(track, 'blockedNote'));
    if (blockedNote) parts.push(`blocked: ${blockedNote}`);
    const blockedBy = getOwn(track, 'blockedBy');
    if (isPlainRecord(blockedBy)) {
      const ref = formatRefValue(blockedBy);
      if (ref) parts.push(`blocked by: ${ref}`);
    }
    lines.push(parts.filter(Boolean).join(' | '));
  }
  return lines;
}

function formatTaskDepCodes(rawDeps: unknown, omitted: OmittedCounts): string | undefined {
  if (!Array.isArray(rawDeps) || rawDeps.length === 0) { omitted.emptyCount += 1; return undefined; }
  const codes = rawDeps
    .map((entry) => {
      if (!isPlainRecord(entry)) return '';
      if ('id' in entry) omitted.hasIds = true;
      return asText(getOwn(entry, 'code')) || asText(getOwn(entry, 'name'));
    })
    .filter((code) => code.length > 0);
  if (codes.length === 0) { omitted.emptyCount += 1; return undefined; }
  return codes.join(', ');
}

function formatFooter(omitted: OmittedCounts): string | undefined {
  const parts: string[] = [];
  if (omitted.allowedActions) parts.push('allowedActions');
  if (omitted.hasIds) parts.push('IDs');
  if (omitted.hasVersions) parts.push('versions');
  if (omitted.emptyCount > 0) parts.push(`${omitted.emptyCount} empty`);
  if (omitted.falseCount > 0) parts.push(`${omitted.falseCount} false`);
  return parts.length > 0 ? `Left out: ${parts.join(', ')}. Use detail: "full" for the full answer.` : undefined;
}

function formatScalarOrList(value: unknown, omitted: OmittedCounts): string | undefined {
  if (value === undefined || value === null || value === '') { omitted.emptyCount += 1; return undefined; }
  if (value === false) { omitted.falseCount += 1; return undefined; }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) { omitted.emptyCount += 1; return undefined; }
    const items = value
      .map((entry) => (isPlainRecord(entry) ? formatRefValue(entry) : formatScalarOrList(entry, omitted)))
      .filter((entry): entry is string => entry !== undefined && entry.length > 0);
    if (items.length === 0) { omitted.emptyCount += 1; return undefined; }
    return items.join(', ');
  }
  if (isPlainRecord(value)) {
    const ref = formatRefValue(value);
    if (ref !== undefined) { if ('id' in value || 'userId' in value) omitted.hasIds = true; return ref; }
    const nested: string[] = [];
    for (const [k, v] of Object.entries(value)) {
      if (k === 'allowedActions') { omitted.allowedActions = true; continue; }
      if (isIdKey(k)) { omitted.hasIds = true; continue; }
      if (isVersionKey(k)) { omitted.hasVersions = true; continue; }
      const formatted = formatScalarOrList(v, omitted);
      if (formatted !== undefined) nested.push(`${k}: ${formatted}`);
    }
    if (nested.length === 0) { omitted.emptyCount += 1; return undefined; }
    return nested.join(', ');
  }
  return String(value);
}

function formatSaveSummary(data: Record<string, unknown>, context: ItemFormatContext): string | undefined {
  if (Array.isArray(getOwn(data, 'results'))) {
    const results = getOwn(data, 'results') as unknown[];
    const saved = results.filter((r) => isPlainRecord(r) && getOwn(r, 'applied') === true).length;
    const failed = results.filter((r) => isPlainRecord(r) && getOwn(r, 'applied') === false);
    const lines = [failed.length > 0 ? `${saved} saved, ${failed.length} failed` : `${saved} saved`];
    for (const fail of failed) {
      if (!isPlainRecord(fail)) continue;
      const code = asText(getOwn(fail, 'code')) || 'item';
      const errCode = asText(getOwn(fail, 'errorCode'));
      const reason = asText(getOwn(fail, 'reason'));
      lines.push(`${code} | ${errCode && reason ? `${errCode}: ${reason}` : reason || errCode || 'failed'}`);
    }
    return lines.join('\n');
  }

  const row = getOwn(data, 'row');
  if (isPlainRecord(row) && 'summary' in data) {
    const level = asText(getOwn(row, 'level'));
    const lines = [level ? `level: ${level}` : 'saved'];
    const followUp = getOwn(data, 'followUp');
    if (isPlainRecord(followUp) && asText(getOwn(followUp, 'text'))) lines.push(asText(getOwn(followUp, 'text')));
    lines.push(...formatWarningLines(getOwn(data, 'warnings')));
    return lines.join('\n');
  }

  const code = asText(getOwn(data, 'code'));
  const rawStatus = getOwn(data, 'status');
  const status = typeof rawStatus === 'string' ? rawStatus : '';
  if (!code && !status) return undefined;
  const headParts = [code, status].filter(Boolean);
  const bodyRecord = isPlainRecord(context.body) ? context.body : undefined;
  const tracksSummary = getOwn(data, 'tracksSummary');
  if (Array.isArray(tracksSummary) && bodyRecord && getOwn(bodyRecord, 'tracks') === 'finish') {
    const doneCount = tracksSummary.filter((t) => isPlainRecord(t) && getOwn(t, 'level') === 'done').length;
    headParts.push(`${doneCount} ${doneCount === 1 ? 'track' : 'tracks'} done`);
  }
  if (bodyRecord) {
    for (const [key, value] of Object.entries(bodyRecord)) {
      if (SAVE_SKIP_BODY_KEYS.has(key) || value === undefined || value === null || value === '') continue;
      if (typeof value === 'string' && value.length > 60) headParts.push(`${key}: (${value.length} chars)`);
      else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') headParts.push(`${key}: ${String(value)}`);
    }
  }
  return [headParts.join(' | '), ...formatWaitingLines(getOwn(data, 'waitingFor')), ...formatWarningLines(getOwn(data, 'warnings'))].join('\n');
}

function isSingleItem(data: Record<string, unknown>): boolean {
  if ('items' in data && Array.isArray(getOwn(data, 'items'))) return false;
  if ('tracksSummary' in data || 'waitingFor' in data || 'linksIn' in data || 'linksOut' in data) return true;
  return typeof getOwn(data, 'code') === 'string' && typeof getOwn(data, 'name') === 'string';
}

export function formatItemShort(data: unknown, context: ItemFormatContext = {}): string | undefined {
  if (!isPlainRecord(data)) return undefined;
  if (context.method !== undefined && WRITE_METHODS.has(context.method.toUpperCase())) {
    return formatSaveSummary(data, context);
  }
  if (!isSingleItem(data)) return undefined;

  const omitted: OmittedCounts = { allowedActions: false, hasIds: false, hasVersions: false, emptyCount: 0, falseCount: 0 };
  const head = [asText(getOwn(data, 'code')), asText(getOwn(data, 'status')), asText(getOwn(data, 'name'))]
    .filter((part) => part.length > 0)
    .join(' | ');
  const lines: string[] = head ? [head] : [];

  for (const [key, value] of Object.entries(data)) {
    if (HEADER_KEYS.has(key)) continue;
    if (key === 'allowedActions') { omitted.allowedActions = true; continue; }
    if (isIdKey(key)) { omitted.hasIds = true; continue; }
    if (isVersionKey(key)) { omitted.hasVersions = true; continue; }
    if (key === 'tracksSummary' || key === 'waitingFor' || key === 'warnings' || key === 'linksIn' || key === 'linksOut') {
      continue;
    }
    if (key === 'steps') {
      if (isPlainRecord(value)) {
        const done = getOwn(value, 'done');
        const total = getOwn(value, 'total');
        if (typeof done === 'number' && typeof total === 'number' && total > 0) {
          lines.push(`steps: ${done} of ${total}`);
          continue;
        }
      }
      omitted.emptyCount += 1;
      continue;
    }
    if (key === 'waitsFor' || key === 'startsAfter') {
      const codes = formatTaskDepCodes(value, omitted);
      if (codes) lines.push(key === 'waitsFor' ? `waits for ${codes}` : `startsAfter: ${codes}`);
      continue;
    }
    const formatted = formatScalarOrList(value, omitted);
    if (formatted !== undefined) lines.push(`${key}: ${formatted}`);
  }

  lines.push(...formatTrackLines(getOwn(data, 'tracksSummary'), omitted));
  lines.push(...formatWaitingLines(getOwn(data, 'waitingFor')));
  lines.push(...formatWarningLines(getOwn(data, 'warnings')));
  const linksIn = formatLinkCodes(getOwn(data, 'linksIn'), 'in');
  const linksOut = formatLinkCodes(getOwn(data, 'linksOut'), 'out');
  if (linksIn) lines.push(linksIn);
  if (linksOut) lines.push(linksOut);

  const footer = formatFooter(omitted);
  if (footer) lines.push(footer);
  return lines.join('\n');
}
