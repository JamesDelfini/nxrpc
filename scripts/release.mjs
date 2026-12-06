#!/usr/bin/env node
/**
 * Cross-platform local release preparation & CI summary script for nxrpc.
 *
 * Verifies git hygiene, version alignment, TypeScript typecheck, Vitest suite,
 * Electron Forge packaging (macOS .dmg + .zip, Windows Inno Setup -setup.exe + portable .zip),
 * platform bundle metadata/integrity checks, SHA-256 checksums, and cross-platform release notes.
 *
 * Never runs `git push` automatically — prints exact manual push commands at the end.
 *
 * Usage:
 *   npm run release
 *   npm run release -- --arch x64
 *   npm run release -- --arch x64,arm64
 *   npm run release -- --version 1.1.0 --commit --tag
 *   npm run release -- --tag --force-tag
 *   npm run release -- --skip-make
 *   node scripts/release.mjs --aggregate-dir release-artifacts --out-dir release-summary --require-platforms macos,windows
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertRequiredPlatforms,
  discoverReleaseArtifacts,
  formatSizeMb,
  verifyWindowsPackagedBundles,
  writeReleaseSummary,
} from './release-lib.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const PACKAGE_LOCK_PATH = path.join(ROOT_DIR, 'package-lock.json');
const CONSTANTS_PATH = path.join(ROOT_DIR, 'src/shared/constants.ts');
const OUT_DIR = path.join(ROOT_DIR, 'out');
const MAKE_DIR = path.join(OUT_DIR, 'make');
const NINTENDO_SCHEME = 'npf71b963c1b7b6d119';

function splitCsvArg(value) {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    version: null,
    arches: [],
    aggregateDir: null,
    outDir: null,
    requirePlatforms: [],
    commit: false,
    tag: false,
    forceTag: false,
    skipMake: false,
    allowDirty: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else if (arg === '--arch') {
      const value = argv[i + 1] ?? '';
      i += 1;
      opts.arches.push(...splitCsvArg(value));
    } else if (arg.startsWith('--arch=')) {
      opts.arches.push(...splitCsvArg(arg.slice('--arch='.length)));
    } else if (arg === '--aggregate-dir') {
      opts.aggregateDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith('--aggregate-dir=')) {
      opts.aggregateDir = arg.slice('--aggregate-dir='.length);
    } else if (arg === '--out-dir') {
      opts.outDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--require-platforms') {
      const value = argv[i + 1] ?? '';
      i += 1;
      opts.requirePlatforms.push(...splitCsvArg(value));
    } else if (arg.startsWith('--require-platforms=')) {
      opts.requirePlatforms.push(...splitCsvArg(arg.slice('--require-platforms='.length)));
    } else if (arg === '--commit') {
      opts.commit = true;
    } else if (arg === '--tag') {
      opts.tag = true;
    } else if (arg === '--force-tag') {
      opts.tag = true;
      opts.forceTag = true;
    } else if (arg === '--skip-make') {
      opts.skipMake = true;
    } else if (arg === '--allow-dirty') {
      opts.allowDirty = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`nxrpc release script (macOS & Windows — local only, never pushes)

Usage:
  npm run release [-- [options]]

Options:
  --version <x.y.z>            Bump package.json, package-lock.json, and NXRPC_USER_AGENT
  --arch <arch[,arch]>         Target architecture(s) to build (e.g. x64, arm64, or x64,arm64)
  --commit                     Commit the version bump when --version is provided
  --tag                        Create local annotated git tag v<version>
  --force-tag                  Create or move local annotated git tag v<version> to HEAD
  --skip-make                  Skip \`npm run make\` and artifact verification
  --allow-dirty                Allow running with uncommitted working tree changes
  --aggregate-dir <dir>        Aggregate already-built artifacts into SHA256SUMS.txt & RELEASE_NOTES.md
  --out-dir <dir>              Output directory for --aggregate-dir summary files
  --require-platforms <list>   Comma-separated required platforms for --aggregate-dir (e.g. macos,windows)
  -h, --help                   Show this help text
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

function execCapture(cmd, args) {
  return execFileSync(cmd, args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  }).trim();
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function validateSemver(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid semver version "${version}". Expected format like 1.0.0.`);
  }
}

function bumpVersionFiles(nextVersion) {
  validateSemver(nextVersion);

  const pkg = readJson(PACKAGE_JSON_PATH);
  pkg.version = nextVersion;
  writeJson(PACKAGE_JSON_PATH, pkg);

  if (fs.existsSync(PACKAGE_LOCK_PATH)) {
    const lock = readJson(PACKAGE_LOCK_PATH);
    lock.version = nextVersion;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = nextVersion;
    }
    writeJson(PACKAGE_LOCK_PATH, lock);
  }

  const constantsSrc = fs.readFileSync(CONSTANTS_PATH, 'utf8');
  const updatedConstants = constantsSrc.replace(
    /nxrpc\/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/,
    `nxrpc/${nextVersion}`,
  );
  if (updatedConstants === constantsSrc && !constantsSrc.includes(`nxrpc/${nextVersion}`)) {
    throw new Error('Could not locate nxrpc/<version> in src/shared/constants.ts');
  }
  fs.writeFileSync(CONSTANTS_PATH, updatedConstants, 'utf8');
}

function verifyVersionAlignment(expectedVersion) {
  const constantsSrc = fs.readFileSync(CONSTANTS_PATH, 'utf8');
  if (!constantsSrc.includes(`nxrpc/${expectedVersion}`)) {
    throw new Error(
      `Version mismatch: package.json is ${expectedVersion}, but src/shared/constants.ts does not contain "nxrpc/${expectedVersion}".`,
    );
  }
  if (fs.existsSync(PACKAGE_LOCK_PATH)) {
    const lock = readJson(PACKAGE_LOCK_PATH);
    if (lock.version !== expectedVersion || lock.packages?.['']?.version !== expectedVersion) {
      throw new Error(
        `Version mismatch: package-lock.json (${lock.version}) does not match package.json (${expectedVersion}).`,
      );
    }
  }
}

function verifyMacBundle(expectedVersion, targetArches) {
  if (process.platform !== 'darwin') {
    return;
  }

  const appBundles = [];
  if (fs.existsSync(OUT_DIR)) {
    for (const entry of fs.readdirSync(OUT_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('nxrpc-darwin-')) continue;
      if (targetArches.length > 0 && !targetArches.some((arch) => entry.name === `nxrpc-darwin-${arch}`)) {
        continue;
      }
      const appPath = path.join(OUT_DIR, entry.name, 'nxrpc.app');
      if (fs.existsSync(appPath)) {
        appBundles.push(appPath);
      }
    }
  }

  if (appBundles.length === 0) {
    throw new Error('No packaged nxrpc.app bundle found under out/nxrpc-darwin-*/nxrpc.app');
  }

  for (const appPath of appBundles) {
    const infoPlistPath = path.join(appPath, 'Contents/Info.plist');
    const plistDump = execCapture('plutil', ['-p', infoPlistPath]);

    const checks = [
      ['CFBundleDisplayName', '"CFBundleDisplayName" => "nxrpc"'],
      ['CFBundleName', '"CFBundleName" => "nxrpc"'],
      ['CFBundleShortVersionString', `"CFBundleShortVersionString" => "${expectedVersion}"`],
      ['CFBundleURLTypes', '"CFBundleURLTypes" => ['],
      ['Nintendo OAuth scheme', `"${NINTENDO_SCHEME}"`],
    ];
    for (const [label, expected] of checks) {
      if (!plistDump.includes(expected)) {
        throw new Error(`Missing or invalid ${label} in ${infoPlistPath} (expected ${expected})`);
      }
    }
    console.log(`✔ Verified macOS bundle metadata & OAuth URL scheme in ${path.relative(ROOT_DIR, infoPlistPath)}`);
  }
}

function runAggregateMode(opts) {
  const pkg = readJson(PACKAGE_JSON_PATH);
  const version = pkg.version;
  const tag = `v${version}`;
  validateSemver(version);

  const searchDir = path.resolve(ROOT_DIR, opts.aggregateDir);
  const outDir = path.resolve(ROOT_DIR, opts.outDir ?? opts.aggregateDir);
  const artifacts = discoverReleaseArtifacts(searchDir);

  if (artifacts.length === 0) {
    throw new Error(`No release artifacts (.dmg, .zip, -setup.exe) found under ${searchDir}.`);
  }

  if (opts.requirePlatforms.length > 0) {
    assertRequiredPlatforms(artifacts, opts.requirePlatforms);
  }

  const summaryPaths = writeReleaseSummary({ version, tag, artifacts, outDir });
  console.log(`✔ Aggregated ${artifacts.length} release artifact(s) for ${tag}:`);
  for (const item of artifacts) {
    console.log(`  - [${item.platform}] ${item.filename} (${formatSizeMb(item.sizeBytes)})`);
  }
  console.log(`✔ Wrote ${path.relative(ROOT_DIR, summaryPaths.checksumsPath)}`);
  console.log(`✔ Wrote ${path.relative(ROOT_DIR, summaryPaths.releaseNotesPath)}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.aggregateDir) {
    runAggregateMode(opts);
    return;
  }

  console.log('==> Step 1: Checking git working tree');
  const branch = execCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const dirtyStatus = execCapture('git', ['status', '--porcelain']);
  if (!opts.allowDirty && dirtyStatus.length > 0) {
    throw new Error(
      'Git working tree is not clean. Commit or stash your changes first (or pass --allow-dirty).',
    );
  }
  if (branch !== 'main') {
    console.warn(`⚠ Current branch is "${branch}" (expected "main" for final release).`);
  }

  if (opts.version) {
    console.log(`==> Step 2: Bumping version to ${opts.version}`);
    bumpVersionFiles(opts.version);
  }

  const pkg = readJson(PACKAGE_JSON_PATH);
  const version = pkg.version;
  const tag = `v${version}`;
  validateSemver(version);
  verifyVersionAlignment(version);
  console.log(`✔ Release version aligned: ${version} (${tag})`);

  console.log('==> Step 3: Running typecheck and tests');
  runNpm(['run', 'typecheck']);
  runNpm(['test']);

  if (opts.version && opts.commit) {
    console.log(`==> Step 4: Committing version bump (${tag})`);
    runCommand('git', ['add', 'package.json', 'package-lock.json', 'src/shared/constants.ts']);
    runCommand('git', ['commit', '-m', `chore(release): bump version to ${version}`]);
  }

  if (opts.tag) {
    console.log(`==> Step 5: Creating local annotated tag ${tag}`);
    const tagArgs = opts.forceTag
      ? ['tag', '-af', tag, '-m', `Release ${tag}`]
      : ['tag', '-a', tag, '-m', `Release ${tag}`];
    runCommand('git', tagArgs);
  }

  let artifacts = [];
  let summaryPaths = null;

  if (!opts.skipMake) {
    const targetArches = opts.arches.length > 0 ? opts.arches : [process.arch];
    const platformLabel = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : process.platform;
    console.log(`==> Step 6: Building ${platformLabel} distributables (arch: ${targetArches.join(', ')})`);
    fs.rmSync(MAKE_DIR, { recursive: true, force: true });

    for (const arch of targetArches) {
      runNpm(['run', 'make', '--', `--arch=${arch}`]);
    }

    console.log('==> Step 7: Verifying packaged bundle and artifacts');
    if (process.platform === 'darwin') {
      verifyMacBundle(version, targetArches);
    } else if (process.platform === 'win32') {
      const verifiedBundles = verifyWindowsPackagedBundles(OUT_DIR, targetArches);
      for (const bundle of verifiedBundles) {
        console.log(`✔ Verified Windows bundle & icon in ${path.relative(ROOT_DIR, bundle.bundleDir)}`);
      }
    }

    artifacts = discoverReleaseArtifacts(MAKE_DIR);
    if (artifacts.length === 0) {
      throw new Error('No .dmg, .zip, or -setup.exe artifacts found under out/make.');
    }

    if (process.platform === 'darwin') {
      for (const artifact of artifacts) {
        if (artifact.path.endsWith('.dmg')) {
          runCommand('hdiutil', ['verify', artifact.path]);
        }
      }
    } else if (process.platform === 'win32') {
      const hasSetupExe = artifacts.some((item) => item.filename.toLowerCase().endsWith('-setup.exe'));
      const hasPortableZip = artifacts.some((item) => item.filename.toLowerCase().endsWith('.zip'));
      if (!hasSetupExe) {
        throw new Error('Expected at least one Windows Inno Setup installer (*-setup.exe) under out/make.');
      }
      if (!hasPortableZip) {
        throw new Error('Expected at least one Windows portable archive (*.zip) under out/make.');
      }
    }

    summaryPaths = writeReleaseSummary({ version, tag, artifacts, outDir: MAKE_DIR });
  }

  const headSha = execCapture('git', ['rev-parse', '--short', 'HEAD']);
  let tagSha = null;
  try {
    tagSha = execCapture('git', ['rev-parse', '--short', `${tag}^{commit}`]);
  } catch {
    tagSha = null;
  }

  console.log('\n============================================================');
  console.log(`nxrpc ${tag} is ready for manual push (HEAD: ${headSha}, branch: ${branch})`);
  console.log('============================================================');

  if (artifacts.length > 0) {
    console.log('\nRelease artifacts:');
    for (const item of artifacts) {
      console.log(
        `  - ${path.relative(ROOT_DIR, item.path)} (${formatSizeMb(item.sizeBytes)})\n    SHA-256: ${item.sha256}`,
      );
    }
    if (summaryPaths) {
      console.log(`  - ${path.relative(ROOT_DIR, summaryPaths.checksumsPath)}`);
      console.log(`  - ${path.relative(ROOT_DIR, summaryPaths.releaseNotesPath)}`);
    }
  }

  console.log('\nManual push commands (never run automatically):');
  if (tagSha !== headSha) {
    console.log(`  git tag -af ${tag} -m "Release ${tag}"`);
  }
  console.log(`  git push origin ${branch}`);
  console.log(`  git push origin ${tag}`);

  if (artifacts.length > 0 && summaryPaths) {
    const uploadArgs = [
      ...artifacts.map((a) => `"${path.relative(ROOT_DIR, a.path)}"`),
      `"${path.relative(ROOT_DIR, summaryPaths.checksumsPath)}"`,
    ].join(' ');
    console.log('\nOptional GitHub Release command (with gh CLI):');
    console.log(
      `  gh release create ${tag} ${uploadArgs} --title "nxrpc ${tag}" --notes-file "${path.relative(ROOT_DIR, summaryPaths.releaseNotesPath)}"`,
    );
  }
  console.log('\nNote: Do not push any local backup/* branches.');
}

try {
  main();
} catch (err) {
  console.error(`\n✖ Release failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
