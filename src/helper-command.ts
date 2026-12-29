// RG03
import { accessSync, constants, statSync } from 'node:fs';
import { join } from 'node:path';

export const PLANMERE_HELPER_INSTRUCTION =
  'To build with agents on this computer, run `planmere guide`.';

export interface FindPlanmereCommandOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly fallbackDirs?: readonly string[];
}

function defaultFallbackDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    return [];
  }
  const dirs = ['/usr/local/bin', '/opt/homebrew/bin'];
  const home = env.HOME?.trim();
  if (home) {
    dirs.push(join(home, '.local', 'bin'));
  }
  return dirs;
}

function commandNames(platform: NodeJS.Platform): readonly string[] {
  if (platform === 'win32') {
    return ['planmere.exe', 'planmere.cmd', 'planmere.bat', 'planmere'];
  }
  return ['planmere'];
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (platform !== 'win32') {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function hasPlanmereCommand(options: FindPlanmereCommandOptions = {}): boolean {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathDirs = (env.PATH ?? '')
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);
  const fallbackDirs = options.fallbackDirs ?? defaultFallbackDirs(env, platform);
  const searchDirs = new Set([...pathDirs, ...fallbackDirs]);
  const names = commandNames(platform);

  for (const dir of searchDirs) {
    for (const name of names) {
      if (isExecutableFile(join(dir, name), platform)) {
        return true;
      }
    }
  }
  return false;
}
