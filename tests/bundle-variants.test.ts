// FR-3.7.11, FR-3.8, MC-AC25, MC-AC26
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpbManifestAny } from '@anthropic-ai/mcpb';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mcpbBin = join(repoRoot, 'node_modules', '.bin', 'mcpb');
const packScript = join(repoRoot, 'scripts', 'pack-bundle.sh');

const DEV_ONLY_PACKAGES = [
  'typescript',
  'vitest',
  'eslint',
  'typescript-eslint',
  'eslint-plugin-security',
  'openapi-typescript',
  '@anthropic-ai/mcpb',
  'js-yaml'
];

const LIVE_KEY_PATTERN = /pmk_[A-Za-z0-9_-]{40}/;

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('PLANMERE_')) {
      delete env[key];
    }
  }
  return env;
}

function collectFiles(rootDir: string, currentDir: string = rootDir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir)) {
    const full = join(currentDir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectFiles(rootDir, full));
    } else {
      results.push(relative(rootDir, full).replaceAll('\\', '/'));
    }
  }
  return results;
}

describe('M2.1 bundle variants and CI workflows', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('FR_3_7_11_pack_both_variants_validate_and_contain_only_expected_files', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'planmere-variants-test-'));
    tempDirs.push(workDir);

    const variants: Array<{ variant: 'prod' | 'dev'; expectedName: string }> = [
      { variant: 'prod', expectedName: 'planmere' },
      { variant: 'dev', expectedName: 'planmere-dev' }
    ];

    for (const { variant, expectedName } of variants) {
      const bundlePath = join(workDir, `${expectedName}.mcpb`);
      const unpackDir = join(workDir, `unpacked-${variant}`);

      const pack = spawnSync(packScript, ['--variant', variant, bundlePath], {
        cwd: repoRoot,
        env: cleanEnv(),
        encoding: 'utf8'
      });
      expect(pack.status, `${variant}: ${pack.stdout}\n${pack.stderr}`).toBe(0);

      const unpack = spawnSync(mcpbBin, ['unpack', bundlePath, unpackDir], {
        cwd: repoRoot,
        env: cleanEnv(),
        encoding: 'utf8'
      });
      expect(unpack.status, `${variant}: ${unpack.stdout}\n${unpack.stderr}`).toBe(0);

      const validate = spawnSync(mcpbBin, ['validate', join(unpackDir, 'manifest.json')], {
        cwd: repoRoot,
        env: cleanEnv(),
        encoding: 'utf8'
      });
      expect(validate.status, `${variant}: ${validate.stdout}\n${validate.stderr}`).toBe(0);

      const manifest = JSON.parse(
        readFileSync(join(unpackDir, 'manifest.json'), 'utf8')
      ) as McpbManifestAny;
      expect(manifest.name).toBe(expectedName);

      const allFiles = collectFiles(unpackDir);
      expect(allFiles).toContain('icon.png');
      expect(allFiles).toContain('assets/icon-128.png');
      expect(allFiles).toContain('dist/index.js');
      expect(allFiles).toContain('manifest.json');
      expect(allFiles.some((f) => f.startsWith('node_modules/@modelcontextprotocol/sdk/'))).toBe(
        true
      );
      expect(allFiles.some((f) => f.startsWith('node_modules/ajv/'))).toBe(true);

      for (const devPkg of DEV_ONLY_PACKAGES) {
        expect(
          allFiles.some((f) => f.startsWith(`node_modules/${devPkg}/`)),
          `${variant}: dev package ${devPkg} must not be in bundle`
        ).toBe(false);
      }

      for (const file of allFiles) {
        expect(basename(file).startsWith('.env'), `${variant}: found env file ${file}`).toBe(false);
        if (!file.endsWith('.png')) {
          const content = readFileSync(join(unpackDir, file), 'utf8');
          expect(LIVE_KEY_PATTERN.test(content), `${variant}: live key pattern in ${file}`).toBe(
            false
          );
        }
      }
    }

    const gitIgnoreDev = spawnSync('git', ['check-ignore', '-q', 'planmere-dev.mcpb'], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(gitIgnoreDev.status).toBe(0);
  }, 60_000);

  it('FR_3_8_publish_attaches_only_prod_and_ci_uploads_dev_artifact_on_push', () => {
    const publishYml = readFileSync(join(repoRoot, '.github', 'workflows', 'publish.yml'), 'utf8');
    expect(publishYml).toContain('planmere.mcpb');
    expect(publishYml).not.toContain('planmere-dev.mcpb');
    expect(publishYml).not.toContain('--variant dev');

    const ciYml = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ciYml).toContain("if: github.event_name == 'push'");
    expect(ciYml).toContain('./scripts/pack-bundle.sh --variant dev');
    expect(ciYml).toContain('actions/upload-artifact@');
    expect(ciYml).toContain('name: planmere-dev-mcpb');
    expect(ciYml).toContain('path: planmere-dev.mcpb');
    expect(ciYml).toContain('retention-days: 14');

    const usesLines = ciYml
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('uses:'));
    expect(usesLines.length).toBeGreaterThanOrEqual(3);
    for (const line of usesLines) {
      expect(line, `action not pinned by 40-char SHA: ${line}`).toMatch(/@[0-9a-f]{40}\b/);
    }
  });
});
