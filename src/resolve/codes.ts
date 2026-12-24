// FR-10.6, MC-AC28
import { randomBytes } from 'node:crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_CODE_PATTERN = /^([A-Za-z]+)-?(\d+)$/;
const COMBINED_CODE_PATTERN = /^([A-Za-z0-9]{2,})-([A-Za-z]+-?\d+)$/;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value.trim());
}

export function normalizeCodeKey(value: string): string {
  return value.trim().toUpperCase().replaceAll('-', '');
}

export function formatItemCode(value: string): string {
  const trimmed = value.trim();
  if (isUuid(trimmed)) {
    return trimmed.toLowerCase();
  }
  const match = ITEM_CODE_PATTERN.exec(trimmed);
  if (match) {
    return `${match[1]!.toUpperCase()}-${match[2]!}`;
  }
  return trimmed.toUpperCase();
}

export function splitCombinedCode(
  value: string
): { readonly project: string; readonly item: string } | undefined {
  const trimmed = value.trim();
  if (isUuid(trimmed)) {
    return undefined;
  }
  const match = COMBINED_CODE_PATTERN.exec(trimmed);
  if (!match) {
    return undefined;
  }
  return {
    project: match[1]!,
    item: formatItemCode(match[2]!)
  };
}

export function generateUuidV7(nowMs: number = Date.now()): string {
  const bytes = randomBytes(16);
  const ts = BigInt(Math.max(0, Math.floor(nowMs)));
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join('-');
}
