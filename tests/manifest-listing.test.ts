// FR-3.7, FR-3.7.1 to FR-3.7.8, FR-3.8, MC-AC25, MC-AC26
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMcpConfigForManifest, type McpbManifestAny } from '@anthropic-ai/mcpb';
import { afterEach, describe, expect, it } from 'vitest';
import { CHANGE_SPEC_PART_TOOL } from '../src/tools/change-spec-part.js';
import { CREATE_TASK_GROUP_TOOL } from '../src/tools/create-task-group.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { FINISH_TOOL } from '../src/tools/finish.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { TICK_STEP_TOOL } from '../src/tools/tick-step.js';
import { WHAT_CHANGED_TOOL } from '../src/tools/what-changed.js';
import { WHAT_IS_NEXT_TOOL } from '../src/tools/what-is-next.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildManifestScript = join(repoRoot, 'scripts', 'build-manifest.mjs');
const mcpbBin = join(repoRoot, 'node_modules', '.bin', 'mcpb');

interface ManifestTool {
  name: string;
  description?: string | undefined;
}

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.subarray(0, 8).equals(pngSignature), `${filePath} is not a PNG`).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii'), `${filePath} missing IHDR`).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function readContractTools(): ManifestTool[] {
  const script = `
    import { readFileSync } from 'node:fs';
    import yaml from 'js-yaml';
    const doc = yaml.load(readFileSync('contract/openapi.yaml', 'utf8'));
    const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
    const out = [];
    for (const pathItem of Object.values(doc.paths ?? {})) {
      if (!pathItem || typeof pathItem !== 'object') continue;
      for (const [key, op] of Object.entries(pathItem)) {
        if (!methods.has(key.toLowerCase()) || !op || typeof op !== 'object') continue;
        if (op['x-mcp-tool']) {
          out.push({ name: op['x-mcp-tool'], description: op.summary });
        }
      }
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repoRoot,
    encoding: 'utf8'
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as ManifestTool[];
}

describe('M2.1 manifest listing and dev variant', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('MC_AC25_prod_manifest_has_all_D2_fields_icons_and_D3_user_config', async () => {
    const manifestPath = join(repoRoot, 'manifest.json');
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const longDesc = readFileSync(join(repoRoot, 'listing', 'long-description.md'), 'utf8');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as McpbManifestAny & {
      icons?: Array<{ src: string; size: string }>;
      privacy_policies?: string[];
      documentation?: string;
      support?: string;
      keywords?: string[];
      prompts_generated?: boolean;
    };

    expect(manifest.manifest_version).toBe('0.3');
    expect(manifest.name).toBe('planmere');
    expect(manifest.display_name).toBe('Planmere');
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.description).toBe('Plan, track and update your Planmere work from Claude.');
    expect(manifest.long_description).toBe(longDesc);
    expect(manifest.author).toEqual({
      name: 'Planmere',
      email: 'support@planmere.com',
      url: 'https://planmere.com'
    });
    expect(manifest.homepage).toBe('https://planmere.com');
    expect(manifest.documentation).toBe('https://github.com/thegayankalinga/planmere-mcp#readme');
    expect(manifest.support).toBe('https://planmere.com');
    expect(manifest.license).toBe('MIT');
    expect(manifest.keywords).toEqual([
      'project management',
      'planning',
      'tasks',
      'features',
      'releases',
      'roadmap'
    ]);
    expect(manifest.privacy_policies).toEqual(['https://planmere.com/privacy']);
    expect(manifest.icon).toBe('icon.png');
    expect(manifest.icons).toEqual([
      { src: 'assets/icon-128.png', size: '128x128' },
      { src: 'icon.png', size: '512x512' }
    ]);
    expect(manifest.tools_generated).toBe(true);
    expect(manifest.prompts_generated).toBe(false);
    expect(manifest.compatibility).toEqual({
      platforms: ['darwin', 'win32', 'linux'],
      runtimes: { node: '>=24.0.0' }
    });

    expect(readPngDimensions(join(repoRoot, 'icon.png'))).toEqual({ width: 512, height: 512 });
    expect(readPngDimensions(join(repoRoot, 'assets', 'icon-128.png'))).toEqual({
      width: 128,
      height: 128
    });

    const userConfig = manifest.user_config ?? {};
    expect(Object.keys(userConfig)).toEqual(['mcp_key']);
    expect(userConfig.mcp_key).toEqual({
      type: 'string',
      title: 'Planmere MCP key',
      description:
        "Paste a key from Planmere › Settings › MCP. It starts with pmk_. Claude Desktop keeps it in your computer's keychain.",
      required: true,
      sensitive: true
    });

    const env = manifest.server.mcp_config.env ?? {};
    expect(env).toEqual({
      PLANMERE_MCP_KEY: '${user_config.mcp_key}',
      PLANMERE_MCP_HOST: 'https://app.planmere.com'
    });
    for (const key of Object.keys(env)) {
      expect(key.startsWith('PLANMERE_CF_')).toBe(false);
    }

    const resolved = await getMcpConfigForManifest({
      manifest,
      extensionPath: '/opt/planmere',
      systemDirs: {},
      userConfig: { mcp_key: 'pmk_placeholder_key' },
      pathSeparator: '/'
    });
    expect(resolved?.env).toEqual({
      PLANMERE_MCP_KEY: 'pmk_placeholder_key',
      PLANMERE_MCP_HOST: 'https://app.planmere.com'
    });
  });

  it('FR_3_7_6_prod_manifest_tools_match_contract_and_generic_tools', () => {
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, 'manifest.json'), 'utf8')
    ) as McpbManifestAny;
    const contractTools = readContractTools();
    expect(contractTools.length).toBeGreaterThan(0);

    const expectedTools: ManifestTool[] = [
      ...contractTools,
      { name: CHANGE_SPEC_PART_TOOL.name, description: CHANGE_SPEC_PART_TOOL.description },
      { name: FINISH_TOOL.name, description: FINISH_TOOL.description },
      { name: WHAT_CHANGED_TOOL.name, description: WHAT_CHANGED_TOOL.description },
      { name: WHAT_IS_NEXT_TOOL.name, description: WHAT_IS_NEXT_TOOL.description },
      { name: TICK_STEP_TOOL.name, description: TICK_STEP_TOOL.description },
      { name: CREATE_TASK_GROUP_TOOL.name, description: CREATE_TASK_GROUP_TOOL.description },
      { name: FIND_OPERATIONS_TOOL.name, description: FIND_OPERATIONS_TOOL.description },
      { name: DESCRIBE_OPERATION_TOOL.name, description: DESCRIBE_OPERATION_TOOL.description },
      { name: RUN_OPERATION_TOOL.name, description: RUN_OPERATION_TOOL.description }
    ];

    expect(manifest.tools).toEqual(expectedTools);
    expect(manifest.tools_generated).toBe(true);
  });

  it('FR_3_7_prod_manifest_has_no_drift_from_fresh_build', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'planmere-manifest-drift-'));
    tempDirs.push(workDir);
    const outFile = join(workDir, 'manifest.json');

    const res = spawnSync(
      process.execPath,
      [buildManifestScript, '--variant', 'prod', '--dist', join(repoRoot, 'dist'), '--out', outFile],
      { cwd: repoRoot, encoding: 'utf8' }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

    const fresh = readFileSync(outFile, 'utf8');
    const committed = readFileSync(join(repoRoot, 'manifest.json'), 'utf8');
    expect(fresh).toBe(committed);
  });

  it('FR_3_8_MC_AC26_dev_manifest_has_D5_fields_and_no_defaults', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'planmere-manifest-dev-'));
    tempDirs.push(workDir);
    const outFile = join(workDir, 'manifest-dev.json');

    const res = spawnSync(
      process.execPath,
      [buildManifestScript, '--variant', 'dev', '--dist', join(repoRoot, 'dist'), '--out', outFile],
      { cwd: repoRoot, encoding: 'utf8' }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

    copyFileSync(join(repoRoot, 'icon.png'), join(workDir, 'icon.png'));
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    copyFileSync(join(repoRoot, 'assets', 'icon-128.png'), join(workDir, 'assets', 'icon-128.png'));

    const validate = spawnSync(mcpbBin, ['validate', outFile], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
    expect(validate.status, `${validate.stdout}\n${validate.stderr}`).toBe(0);

    const manifest = JSON.parse(readFileSync(outFile, 'utf8')) as McpbManifestAny & {
      screenshots?: string[];
    };
    expect(manifest.name).toBe('planmere-dev');
    expect(manifest.display_name).toBe('Planmere (dev)');
    expect(manifest.description).toBe('Planmere dev build. Reaches dev.planmere.com only.');
    expect(manifest.long_description).toBe(
      'Dev build of Planmere for Claude, for the Planmere team. It reaches https://dev.planmere.com only, behind Cloudflare Access. Customers use the Planmere extension.'
    );
    expect(manifest.screenshots).toBeUndefined();

    const userConfig = manifest.user_config ?? {};
    expect(Object.keys(userConfig)).toEqual([
      'mcp_key',
      'cf_access_client_id',
      'cf_access_client_secret'
    ]);
    expect(userConfig.mcp_key).toEqual({
      type: 'string',
      title: 'Planmere MCP key',
      description: 'Paste a key from dev.planmere.com › Settings › MCP. It starts with pmk_.',
      required: true,
      sensitive: true
    });
    expect(userConfig.cf_access_client_id).toEqual({
      type: 'string',
      title: 'Cloudflare Access client ID',
      description: 'Dev service token client ID.',
      required: true
    });
    expect(userConfig.cf_access_client_secret).toEqual({
      type: 'string',
      title: 'Cloudflare Access client secret',
      description: 'Dev service token client secret.',
      required: true,
      sensitive: true
    });

    for (const field of Object.values(userConfig)) {
      expect(field.default).toBeUndefined();
    }

    expect(manifest.server.mcp_config.env).toEqual({
      PLANMERE_MCP_KEY: '${user_config.mcp_key}',
      PLANMERE_MCP_HOST: 'https://dev.planmere.com',
      PLANMERE_CF_ACCESS_CLIENT_ID: '${user_config.cf_access_client_id}',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: '${user_config.cf_access_client_secret}'
    });
  });
});
