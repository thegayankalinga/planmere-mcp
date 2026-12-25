// FR-3.7, FR-3.8, MC-AC25, MC-AC26
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

function parseArgs(argv) {
  let variant = '';
  let distDir = '';
  let outFile = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--variant') {
      variant = argv[i + 1] ?? '';
      i += 1;
    } else if (arg === '--dist') {
      distDir = argv[i + 1] ?? '';
      i += 1;
    } else if (arg === '--out') {
      outFile = argv[i + 1] ?? '';
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (variant !== 'prod' && variant !== 'dev') {
    throw new Error('Usage: build-manifest.mjs --variant prod|dev --dist <dir> --out <file>');
  }
  if (!distDir || !outFile) {
    throw new Error('Both --dist and --out are required.');
  }

  return { variant, distDir: resolve(distDir), outFile: resolve(outFile) };
}

async function readCleanDescription(distDir) {
  const mod = await import(pathToFileURL(join(distDir, 'tools', 'compact-schema.js')).href);
  if (typeof mod.cleanDescription !== 'function') {
    throw new Error('Missing cleanDescription export in tools/compact-schema.js');
  }
  return mod.cleanDescription;
}

function readContractTools(contractPath, cleanDescription) {
  const doc = yaml.load(readFileSync(contractPath, 'utf8'));
  if (!doc || typeof doc !== 'object' || !doc.paths || typeof doc.paths !== 'object') {
    throw new Error(`Invalid OpenAPI document at ${contractPath}`);
  }

  const tools = [];
  for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    for (const [methodKey, op] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(methodKey.toLowerCase()) || !op || typeof op !== 'object') continue;
      const toolName = op['x-mcp-tool'];
      if (typeof toolName !== 'string' || toolName.trim() === '') continue;
      const summary = typeof op.summary === 'string' ? cleanDescription(op.summary) : '';
      if (!summary) {
        throw new Error(`Missing summary for x-mcp-tool "${toolName}" at ${methodKey} ${pathKey}`);
      }
      tools.push({ name: toolName, description: summary });
    }
  }
  return tools;
}

async function readExtraTools(distDir) {
  const [changeSpecMod, finishMod, whatChangedMod, whatIsNextMod, tickStepMod, createTaskGroupMod] =
    await Promise.all([
      import(pathToFileURL(join(distDir, 'tools', 'change-spec-part.js')).href),
      import(pathToFileURL(join(distDir, 'tools', 'finish.js')).href),
      import(pathToFileURL(join(distDir, 'tools', 'what-changed.js')).href),
      import(pathToFileURL(join(distDir, 'tools', 'what-is-next.js')).href),
      import(pathToFileURL(join(distDir, 'tools', 'tick-step.js')).href),
      import(pathToFileURL(join(distDir, 'tools', 'create-task-group.js')).href)
    ]);
  return [
    { name: changeSpecMod.CHANGE_SPEC_PART_TOOL.name, description: changeSpecMod.CHANGE_SPEC_PART_TOOL.description },
    { name: finishMod.FINISH_TOOL.name, description: finishMod.FINISH_TOOL.description },
    { name: whatChangedMod.WHAT_CHANGED_TOOL.name, description: whatChangedMod.WHAT_CHANGED_TOOL.description },
    { name: whatIsNextMod.WHAT_IS_NEXT_TOOL.name, description: whatIsNextMod.WHAT_IS_NEXT_TOOL.description },
    { name: tickStepMod.TICK_STEP_TOOL.name, description: tickStepMod.TICK_STEP_TOOL.description },
    {
      name: createTaskGroupMod.CREATE_TASK_GROUP_TOOL.name,
      description: createTaskGroupMod.CREATE_TASK_GROUP_TOOL.description
    }
  ];
}

async function readGenericTools(distDir) {
  const [findMod, describeMod, runMod] = await Promise.all([
    import(pathToFileURL(join(distDir, 'tools', 'find.js')).href),
    import(pathToFileURL(join(distDir, 'tools', 'describe.js')).href),
    import(pathToFileURL(join(distDir, 'tools', 'run.js')).href)
  ]);

  return [
    { name: findMod.FIND_OPERATIONS_TOOL.name, description: findMod.FIND_OPERATIONS_TOOL.description },
    {
      name: describeMod.DESCRIBE_OPERATION_TOOL.name,
      description: describeMod.DESCRIBE_OPERATION_TOOL.description
    },
    { name: runMod.RUN_OPERATION_TOOL.name, description: runMod.RUN_OPERATION_TOOL.description }
  ];
}

async function readManifestPrompts(distDir) {
  const catalogPath = join(distDir, 'prompts', 'catalog.js');
  const mod = await import(pathToFileURL(catalogPath).href);
  if (typeof mod.getManifestPrompts !== 'function') {
    throw new Error(`Missing getManifestPrompts export at ${catalogPath}`);
  }
  return mod.getManifestPrompts();
}

function buildUserConfig(variant) {
  if (variant === 'dev') {
    return {
      mcp_key: {
        type: 'string',
        title: 'Planmere MCP key',
        description: 'Paste a key from dev.planmere.com › Settings › MCP. It starts with pmk_.',
        required: true,
        sensitive: true
      },
      cf_access_client_id: {
        type: 'string',
        title: 'Cloudflare Access client ID',
        description: 'Dev service token client ID.',
        required: true
      },
      cf_access_client_secret: {
        type: 'string',
        title: 'Cloudflare Access client secret',
        description: 'Dev service token client secret.',
        required: true,
        sensitive: true
      }
    };
  }

  return {
    mcp_key: {
      type: 'string',
      title: 'Planmere MCP key',
      description:
        "Paste a key from Planmere › Settings › MCP. It starts with pmk_. Claude Desktop keeps it in your computer's keychain.",
      required: true,
      sensitive: true
    }
  };
}

function buildEnv(variant) {
  if (variant === 'dev') {
    return {
      PLANMERE_MCP_KEY: '${user_config.mcp_key}',
      PLANMERE_MCP_HOST: 'https://dev.planmere.com',
      PLANMERE_CF_ACCESS_CLIENT_ID: '${user_config.cf_access_client_id}',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: '${user_config.cf_access_client_secret}'
    };
  }

  return {
    PLANMERE_MCP_KEY: '${user_config.mcp_key}',
    PLANMERE_MCP_HOST: 'https://app.planmere.com'
  };
}

async function main() {
  const { variant, distDir, outFile } = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const cleanDescription = await readCleanDescription(distDir);
  const contractTools = readContractTools(join(repoRoot, 'contract', 'openapi.yaml'), cleanDescription);
  const extraTools = await readExtraTools(distDir);
  const genericTools = await readGenericTools(distDir);
  const prompts = await readManifestPrompts(distDir);

  const isDev = variant === 'dev';
  const longDescription = isDev
    ? 'Dev build of Planmere for Claude, for the Planmere team. It reaches https://dev.planmere.com only, behind Cloudflare Access. Customers use the Planmere extension.'
    : readFileSync(join(repoRoot, 'listing', 'long-description.md'), 'utf8');

  const manifest = {
    manifest_version: '0.3',
    name: isDev ? 'planmere-dev' : 'planmere',
    display_name: isDev ? 'Planmere (dev)' : 'Planmere',
    version: pkg.version,
    description: isDev
      ? 'Planmere dev build. Reaches dev.planmere.com only.'
      : 'Plan, track and update your Planmere work from Claude.',
    long_description: longDescription,
    author: {
      name: 'Planmere',
      email: 'support@planmere.com',
      url: 'https://planmere.com'
    },
    repository: {
      type: 'git',
      url: 'https://github.com/thegayankalinga/planmere-mcp.git'
    },
    homepage: 'https://planmere.com',
    documentation: 'https://github.com/thegayankalinga/planmere-mcp#readme',
    support: 'https://planmere.com',
    license: 'MIT',
    keywords: ['project management', 'planning', 'tasks', 'features', 'releases', 'roadmap'],
    privacy_policies: ['https://planmere.com/privacy'],
    icon: 'icon.png',
    icons: [
      { src: 'assets/icon-128.png', size: '128x128' },
      { src: 'icon.png', size: '512x512' }
    ],
    compatibility: {
      platforms: ['darwin', 'win32', 'linux'],
      runtimes: {
        node: '>=24.0.0'
      }
    },
    server: {
      type: 'node',
      entry_point: 'dist/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/dist/index.js'],
        env: buildEnv(variant)
      }
    },
    tools: [...contractTools, ...extraTools, ...genericTools],
    tools_generated: true,
    prompts,
    prompts_generated: false,
    user_config: buildUserConfig(variant)
  };

  writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

await main();
