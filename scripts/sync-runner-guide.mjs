#!/usr/bin/env node
// RG03, RU-AC19: Sync and verify src/prompts/runner-guide.ts from ../planmere-runner/guide/runner.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SOURCE_LABEL = '../planmere-runner/guide/runner.json';
export const COPY_LABEL = 'src/prompts/runner-guide.ts';
const TARGET_PART_ID = 'ai-apps';
const TARGET_PART_TITLE = 'With an AI app';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

function parseArgs(argv) {
  let write = false;
  let repoRoot = DEFAULT_REPO_ROOT;
  let runnerRepoRoot = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write') {
      write = true;
    } else if (arg === '--repo') {
      repoRoot = resolve(argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--runner') {
      runnerRepoRoot = resolve(argv[i + 1] ?? '');
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    write,
    repoRoot,
    runnerRepoRoot: runnerRepoRoot || resolve(repoRoot, '../planmere-runner')
  };
}

function readAiAppsPart(sourcePath) {
  const raw = readFileSync(sourcePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.parts)) {
    throw new Error(`Invalid ${SOURCE_LABEL}: missing parts array.`);
  }
  const part = parsed.parts.find(
    (entry) => entry && entry.id === TARGET_PART_ID && entry.title === TARGET_PART_TITLE
  );
  if (!part || typeof part.body !== 'string' || part.body.trim().length === 0) {
    throw new Error(
      `Missing part "${TARGET_PART_TITLE}" (${TARGET_PART_ID}) in ${SOURCE_LABEL}.`
    );
  }
  return part;
}

export function renderRunnerGuideTs(part) {
  return [
    `// Generated from ${SOURCE_LABEL} by scripts/sync-runner-guide.mjs. Do not edit by hand.`,
    '// RG03, RU-AC19',
    `export const RUNNER_GUIDE_SOURCE = ${JSON.stringify(SOURCE_LABEL)};`,
    `export const RUNNER_GUIDE_AI_APPS_TITLE = ${JSON.stringify(part.title)};`,
    `export const RUNNER_GUIDE_AI_APPS_TEXT = ${JSON.stringify(part.body)};`,
    ''
  ].join('\n');
}

export function checkRunnerGuide({
  repoRoot = DEFAULT_REPO_ROOT,
  runnerRepoRoot = resolve(repoRoot, '../planmere-runner'),
  ci = process.env.CI === '1' || process.env.CI === 'true'
} = {}) {
  const copyPath = resolve(repoRoot, COPY_LABEL);
  if (!existsSync(copyPath)) {
    return {
      ok: false,
      skipped: false,
      error: `Missing ${COPY_LABEL} (copy from ${SOURCE_LABEL}).`
    };
  }

  const sourcePath = resolve(runnerRepoRoot, 'guide/runner.json');
  if (!existsSync(sourcePath)) {
    if (ci) {
      return { ok: true, skipped: true, error: null };
    }
    return {
      ok: false,
      skipped: false,
      error: `Missing source file ${SOURCE_LABEL} (expected at ${sourcePath}).`
    };
  }

  const part = readAiAppsPart(sourcePath);
  const expected = renderRunnerGuideTs(part);
  const actual = readFileSync(copyPath, 'utf8');
  if (actual !== expected) {
    return {
      ok: false,
      skipped: false,
      error: `${COPY_LABEL} is older than or differs from ${SOURCE_LABEL}. Run: node scripts/sync-runner-guide.mjs --write`
    };
  }

  return { ok: true, skipped: false, error: null };
}

export function writeRunnerGuide({
  repoRoot = DEFAULT_REPO_ROOT,
  runnerRepoRoot = resolve(repoRoot, '../planmere-runner')
} = {}) {
  const sourcePath = resolve(runnerRepoRoot, 'guide/runner.json');
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing source file ${SOURCE_LABEL} (expected at ${sourcePath}).`);
  }
  const part = readAiAppsPart(sourcePath);
  const copyPath = resolve(repoRoot, COPY_LABEL);
  mkdirSync(dirname(copyPath), { recursive: true });
  writeFileSync(copyPath, renderRunnerGuideTs(part), 'utf8');
}

function main() {
  const { write, repoRoot, runnerRepoRoot } = parseArgs(process.argv.slice(2));
  if (write) {
    writeRunnerGuide({ repoRoot, runnerRepoRoot });
    console.log(`Synced ${COPY_LABEL} from ${SOURCE_LABEL}.`);
    return;
  }
  const result = checkRunnerGuide({ repoRoot, runnerRepoRoot });
  if (result.skipped) {
    console.log(`Runner guide freshness check skipped (CI=1, ${SOURCE_LABEL} not present).`);
    return;
  }
  if (!result.ok) {
    console.error(`ERROR: ${result.error}`);
    process.exit(1);
  }
  console.log(`Runner guide check passed (${COPY_LABEL} matches ${SOURCE_LABEL}).`);
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  main();
}
