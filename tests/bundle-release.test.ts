// FR-3.1, FR-3.2, FR-3.6, MC-AC20
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMcpConfigForManifest, type McpbManifestAny } from '@anthropic-ai/mcpb';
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
  '@anthropic-ai/mcpb'
];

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

describe('M1.3 bundle, release workflow, and README', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('FR_3_2_manifest_passes_mcpb_validate_and_maps_P3_env_vars', async () => {
    const manifestPath = join(repoRoot, 'manifest.json');
    const validate = spawnSync(mcpbBin, ['validate', manifestPath], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(validate.status, `${validate.stdout}\n${validate.stderr}`).toBe(0);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as McpbManifestAny;
    expect(manifest.name).toBe('planmere');
    expect(manifest.server.type).toBe('node');
    expect(manifest.server.entry_point).toBe('dist/index.js');
    expect(manifest.server.mcp_config.command).toBe('node');
    expect(manifest.server.mcp_config.args).toEqual(['${__dirname}/dist/index.js']);

    const userConfig = manifest.user_config ?? {};
    expect(userConfig.mcp_key?.required).toBe(true);
    expect(userConfig.mcp_key?.sensitive).toBe(true);
    expect(userConfig.mcp_host?.default).toBe('https://app.planmere.com');
    expect(userConfig.cf_access_client_id?.required).toBe(false);
    expect(userConfig.cf_access_client_secret?.required).toBe(false);
    expect(userConfig.cf_access_client_secret?.sensitive).toBe(true);

    const resolvedDefault = await getMcpConfigForManifest({
      manifest,
      extensionPath: '/opt/planmere',
      systemDirs: {},
      userConfig: { mcp_key: 'pmk_placeholder_key' },
      pathSeparator: '/'
    });
    expect(resolvedDefault?.args).toEqual(['/opt/planmere/dist/index.js']);
    expect(resolvedDefault?.env).toEqual({
      PLANMERE_MCP_KEY: 'pmk_placeholder_key',
      PLANMERE_MCP_HOST: 'https://app.planmere.com',
      PLANMERE_CF_ACCESS_CLIENT_ID: '',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: ''
    });

    const resolvedWithCf = await getMcpConfigForManifest({
      manifest,
      extensionPath: '/opt/planmere',
      systemDirs: {},
      userConfig: {
        mcp_key: 'pmk_placeholder_key',
        mcp_host: 'https://dev.planmere.com',
        cf_access_client_id: 'cf-id',
        cf_access_client_secret: 'cf-secret'
      },
      pathSeparator: '/'
    });
    expect(resolvedWithCf?.env).toEqual({
      PLANMERE_MCP_KEY: 'pmk_placeholder_key',
      PLANMERE_MCP_HOST: 'https://dev.planmere.com',
      PLANMERE_CF_ACCESS_CLIENT_ID: 'cf-id',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: 'cf-secret'
    });
  });

  it('FR_3_6_pack_bundle_contains_only_dist_manifest_package_and_runtime_node_modules', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'planmere-mcpb-test-'));
    tempDirs.push(workDir);
    const bundlePath = join(workDir, 'planmere.mcpb');
    const unpackDir = join(workDir, 'unpacked');

    const pack = spawnSync(packScript, [bundlePath], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(pack.status, `${pack.stdout}\n${pack.stderr}`).toBe(0);

    const unpack = spawnSync(mcpbBin, ['unpack', bundlePath, unpackDir], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(unpack.status, `${unpack.stdout}\n${unpack.stderr}`).toBe(0);

    const topLevel = readdirSync(unpackDir).sort();
    expect(topLevel).toEqual(['dist', 'manifest.json', 'node_modules', 'package.json']);

    const allFiles = collectFiles(unpackDir);
    expect(allFiles).toContain('manifest.json');
    expect(allFiles).toContain('dist/index.js');
    expect(allFiles.some((f) => f.startsWith('node_modules/@modelcontextprotocol/sdk/'))).toBe(true);
    expect(allFiles.some((f) => f.startsWith('node_modules/ajv/'))).toBe(true);

    for (const devPkg of DEV_ONLY_PACKAGES) {
      expect(
        allFiles.some((f) => f.startsWith(`node_modules/${devPkg}/`)),
        `dev package ${devPkg} must not be in bundle`
      ).toBe(false);
    }

    for (const file of allFiles) {
      expect(basename(file).startsWith('.env'), `found env file ${file}`).toBe(false);
      if (!file.startsWith('node_modules/')) {
        expect(file.startsWith('tests/'), `found test file ${file}`).toBe(false);
        expect(file.includes('.test.'), `found test file ${file}`).toBe(false);
        expect(file.includes('.spec.'), `found spec file ${file}`).toBe(false);
      }
    }

    const smoke = spawnSync(process.execPath, [join(unpackDir, 'dist', 'index.js')], {
      cwd: unpackDir,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(smoke.status).toBe(1);
    expect(smoke.stderr).toContain('PLANMERE_MCP_KEY is not set');
    expect(smoke.stdout).toBe('');

    const gitIgnore = spawnSync('git', ['check-ignore', '-q', 'planmere.mcpb'], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(gitIgnore.status).toBe(0);
  }, 30_000);

  it('FR_3_1_npm_publish_dry_run_includes_only_allowed_files', () => {
    const dryRun = spawnSync('npm', ['publish', '--dry-run', '--json'], {
      cwd: repoRoot,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    expect(dryRun.status, `${dryRun.stdout}\n${dryRun.stderr}`).toBe(0);

    const parsed = JSON.parse(dryRun.stdout) as {
      files?: Array<{ path: string }>;
      '@planmere/mcp'?: { files?: Array<{ path: string }> };
    };
    const entries = parsed.files ?? parsed['@planmere/mcp']?.files ?? [];
    const paths = entries.map((entry) => entry.path);
    expect(paths).toContain('package.json');
    expect(paths).toContain('manifest.json');
    expect(paths).toContain('README.md');
    expect(paths).toContain('LICENSE');
    expect(paths).toContain('dist/index.js');

    const allowedExact = new Set(['package.json', 'manifest.json', 'README.md', 'LICENSE']);
    for (const filePath of paths) {
      const ok = allowedExact.has(filePath) || filePath.startsWith('dist/');
      expect(ok, `unexpected published file: ${filePath}`).toBe(true);
    }
  });

  it('FR_3_6_publish_workflow_uses_oidc_pinned_actions_and_npm_environment', () => {
    const workflow = readFileSync(
      join(repoRoot, '.github', 'workflows', 'publish.yml'),
      'utf8'
    );
    expect(workflow).toContain("tags:");
    expect(workflow).toContain("'v*'");
    expect(workflow).toContain('environment: npm');
    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain('npm publish --provenance --access public');
    expect(workflow).toContain('./scripts/pack-bundle.sh');
    expect(workflow).toContain('planmere.mcpb');
    expect(workflow).not.toContain('NPM_TOKEN');
    expect(workflow).not.toContain('NODE_AUTH_TOKEN');

    const usesLines = workflow
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('uses:'));
    expect(usesLines.length).toBeGreaterThanOrEqual(2);
    for (const line of usesLines) {
      expect(line, `action not pinned by 40-char SHA: ${line}`).toMatch(/@[0-9a-f]{40}\b/);
    }
  });

  it('MC_AC20_readme_setup_texts_match_web_plan_24_G6', () => {
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain('Download planmere.mcpb');
    expect(readme).toContain('Open the file. Claude Desktop asks if you want to install it.');
    expect(readme).toContain("Paste your key when it asks. It's kept in your computer's keychain.");
    expect(readme).toContain(
      'claude mcp add planmere --env PLANMERE_MCP_KEY=pmk_your_key -- npx -y @planmere/mcp'
    );
    expect(readme).toContain(
      'Start Claude Code. Ask it, for example: "What\'s due this week in Planmere?"'
    );
    expect(readme).toContain(
      "Add this to your app's MCP settings (Cursor, Windsurf and most others):"
    );
    expect(readme).toContain('"PLANMERE_MCP_KEY": "pmk_your_key"');
    expect(readme).toContain('"@planmere/mcp"');
    expect(readme).not.toMatch(/[\u2013\u2014]/);
  });
});
