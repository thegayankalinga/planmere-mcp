// FR-3.1, FR-3.7, FR-3.8, MC-AC20, MC-AC25
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { PROMPT_CATALOG } from '../src/prompts/catalog.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildManifestScript = join(repoRoot, 'scripts', 'build-manifest.mjs');

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('PLANMERE_')) {
      delete env[key];
    }
  }
  return env;
}

describe('M2.3 release close-out', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('FR_3_7_neither_prod_nor_dev_manifest_has_screenshots_key', () => {
    const prodManifest = JSON.parse(
      readFileSync(join(repoRoot, 'manifest.json'), 'utf8')
    ) as Record<string, unknown>;
    expect('screenshots' in prodManifest).toBe(false);

    const workDir = mkdtempSync(join(tmpdir(), 'planmere-m23-dev-'));
    tempDirs.push(workDir);
    const devOut = join(workDir, 'manifest-dev.json');

    const res = spawnSync(
      process.execPath,
      [buildManifestScript, '--variant', 'dev', '--dist', join(repoRoot, 'dist'), '--out', devOut],
      { cwd: repoRoot, env: cleanEnv(), encoding: 'utf8' }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

    const devManifest = JSON.parse(readFileSync(devOut, 'utf8')) as Record<string, unknown>;
    expect('screenshots' in devManifest).toBe(false);
  });

  it('MC_AC25_package_and_manifest_version_are_0_2_0', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'manifest.json'), 'utf8')) as {
      version: string;
    };
    expect(pkg.version).toBe('0.2.0');
    expect(manifest.version).toBe('0.2.0');
  });

  it('FR_3_1_npm_publish_dry_run_lists_only_allowed_files', () => {
    const dryRun = spawnSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(dryRun.status, `${dryRun.stdout}\n${dryRun.stderr}`).toBe(0);

    const parsed = JSON.parse(dryRun.stdout) as Array<{ files?: Array<{ path: string }> }>;
    const paths = (parsed[0]?.files ?? []).map((entry) => entry.path);
    expect(paths).toContain('package.json');
    expect(paths).toContain('manifest.json');
    expect(paths).toContain('README.md');
    expect(paths).toContain('LICENSE');
    expect(paths).toContain('dist/index.js');

    const allowedExact = new Set(['package.json', 'manifest.json', 'README.md', 'LICENSE']);
    for (const filePath of paths) {
      const ok = allowedExact.has(filePath) || filePath.startsWith('dist/');
      expect(ok, `unexpected npm publish file: ${filePath}`).toBe(true);
    }
  });

  it('MC_AC20_readme_has_D10_download_link_prompts_section_and_settings_note', () => {
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain(
      'https://github.com/thegayankalinga/planmere-mcp/releases/latest/download/planmere.mcpb'
    );
    expect(readme).toContain('## Ready-made prompts');
    for (const prompt of PROMPT_CATALOG) {
      expect(readme).toContain(prompt.title);
    }
    expect(readme).toContain(
      'The Claude Desktop extension asks only for the key; these settings are for npx.'
    );
    expect(readme).not.toContain('planmere-dev.mcpb');
    expect(readme).not.toContain('planmere-dev');
    expect(readme).not.toMatch(/[\u2013\u2014]/);
  });
});
