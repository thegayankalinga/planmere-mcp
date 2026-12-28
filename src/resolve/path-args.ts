// FR-4.5, FR-10.6
import { isPlainRecord } from './lookup.js';

export type LiftPathArgsResult =
  | { readonly ok: true; readonly changed: boolean }
  | { readonly ok: false; readonly error: string };

export function liftTopLevelPathArgs(
  nextInput: Record<string, unknown>,
  existingPath: Record<string, unknown>,
  inputSchema: Readonly<Record<string, unknown>>
): LiftPathArgsResult {
  const topProps = isPlainRecord(inputSchema.properties) ? inputSchema.properties : undefined;
  const pathSchema = topProps && isPlainRecord(topProps.path) ? topProps.path : undefined;
  const pathProps = pathSchema && isPlainRecord(pathSchema.properties) ? pathSchema.properties : undefined;
  if (!topProps || !pathProps) {
    return { ok: true, changed: false };
  }
  if (nextInput.path !== undefined && !isPlainRecord(nextInput.path)) {
    return { ok: true, changed: false };
  }

  let changed = false;
  for (const [key, value] of Object.entries(nextInput)) {
    const isPathProp = Object.prototype.hasOwnProperty.call(pathProps, key);
    const isTopProp = Object.prototype.hasOwnProperty.call(topProps, key);
    if (!isPathProp || isTopProp) {
      continue;
    }

    Reflect.deleteProperty(nextInput, key);
    if (value === undefined) {
      continue;
    }

    const hasExisting =
      Object.prototype.hasOwnProperty.call(existingPath, key) && existingPath[key] !== undefined;
    if (hasExisting) {
      if (!Object.is(existingPath[key], value)) {
        return {
          ok: false,
          error: `Invalid input: ${key} and path.${key} have different values.`
        };
      }
      continue;
    }

    existingPath[key] = value;
    changed = true;
  }

  return { ok: true, changed };
}
