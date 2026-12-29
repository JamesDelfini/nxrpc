#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  discoverReleaseArtifacts,
  formatSizeMb,
  getExpectedArtifactFilenames,
  verifyPackagingSummary,
  writeReleaseSummary,
} from './release-lib.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const MAKE_DIR = path.join(ROOT_DIR, 'out', 'make');

function splitCsvArg(value) {
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts;
}

function parseArgs(argv) {
  const opts = {
    arches: [],
    skipSmoke: false,
    skipMake: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--arch') {
      opts.arches.push(...splitCsvArg(argv[i + 1] ?? ''));
      i += 1;
    } else if (arg.startsWith('--arch=')) {
      opts.arches.push(...splitCsvArg(arg.slice('--arch='.length)));
    } else if (arg === '--skip-smoke') {
      opts.skipSmoke = true;
    } else if (arg === '--skip-make') {
      opts.skipMake = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`nxrpc packaging & updater verification script

Usage:
  npm run verify:packaging [-- [options]]

Options:
  --arch <arch[,arch]>   Target architecture(s) to build and verify (default: current arch)
  --skip-smoke           Skip npm run package && npm run smoke
  --skip-make            Skip npm run make and verify existing out/make artifacts
  -h, --help             Show this help text
`);
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(' ')}`);
  }
}

function runNpm(args) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    runCommand(process.execPath, [npmExecPath, ...args]);
    return;
  }
  if (process.platform === 'win32') {
    runCommand('npm.cmd', args, { shell: true });
    return;
  }
  runCommand('npm', args);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const version = String(pkg.version);
  const tag = `v${version}`;
  const targetArches = opts.arches.length > 0 ? opts.arches : [process.arch];
  const expectedFilenames = getExpectedArtifactFilenames({
    version,
    platform: process.platform,
    arches: targetArches,
  });

  console.log('==> Step 1: Running typecheck and tests');
  runNpm(['run', 'typecheck']);
  runNpm(['test']);

  if (!opts.skipSmoke) {
    console.log('==> Step 2: Running packaged smoke verification');
    runNpm(['run', 'package']);
    runNpm(['run', 'smoke']);
  }

  if (!opts.skipMake) {
    console.log(`==> Step 3: Building distributables (${process.platform}: ${targetArches.join(', ')})`);
    fs.rmSync(MAKE_DIR, { recursive: true, force: true });
    for (const arch of targetArches) {
      runNpm(['run', 'make', '--', `--arch=${arch}`]);
    }
  }

  console.log('==> Step 4: Verifying release filenames, checksums, and release notes');
  const artifacts = discoverReleaseArtifacts(MAKE_DIR);
  if (process.platform === 'darwin') {
    for (const artifact of artifacts) {
      if (artifact.path.endsWith('.dmg')) {
        runCommand('hdiutil', ['verify', artifact.path]);
      }
    }
  }

  const summaryPaths = writeReleaseSummary({ tag, artifacts, outDir: MAKE_DIR });
  const checksumsContent = fs.readFileSync(summaryPaths.checksumsPath, 'utf8');
  const releaseNotesContent = fs.readFileSync(summaryPaths.releaseNotesPath, 'utf8');
  verifyPackagingSummary({
    expectedFilenames,
    artifacts,
    checksumsContent,
    releaseNotesContent,
  });

  console.log(`\n✔ Verified ${expectedFilenames.length} release artifact(s) for ${tag}:`);
  for (const filename of expectedFilenames) {
    const artifact = artifacts.find((item) => item.filename === filename);
    console.log(`  - ${filename} (${formatSizeMb(artifact.sizeBytes)})`);
  }
  console.log(`✔ Verified ${path.relative(ROOT_DIR, summaryPaths.checksumsPath)}`);
  console.log(`✔ Verified ${path.relative(ROOT_DIR, summaryPaths.releaseNotesPath)}`);
}

try {
  main();
} catch (err) {
  console.error(`\n✖ Packaging verification failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
