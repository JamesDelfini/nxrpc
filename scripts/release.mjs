#!/usr/bin/env node
/**
 * Local release preparation script for nxrpc.
 *
 * Verifies git hygiene, version alignment, TypeScript typecheck, Vitest suite,
 * Electron Forge macOS packaging (.dmg + .zip), Info.plist URL scheme registration,
 * DMG integrity (`hdiutil verify`), SHA-256 checksums, and GitHub release notes.
 *
 * Never runs `git push` automatically — prints exact manual push commands at the end.
 *
 * Usage:
 *   npm run release
 *   npm run release -- --version 1.0.1 --commit --tag
 *   npm run release -- --tag --force-tag
 *   npm run release -- --skip-make
 */

import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const PACKAGE_LOCK_PATH = path.join(ROOT_DIR, 'package-lock.json');
const CONSTANTS_PATH = path.join(ROOT_DIR, 'src/shared/constants.ts');
const OUT_DIR = path.join(ROOT_DIR, 'out');
const MAKE_DIR = path.join(OUT_DIR, 'make');
const NINTENDO_SCHEME = 'npf71b963c1b7b6d119';

function parseArgs(argv) {
  const opts = {
    version: null,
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
  console.log(`nxrpc release script (local only — never pushes)

Usage:
  npm run release [-- [options]]

Options:
  --version <x.y.z>  Bump package.json, package-lock.json, and NXRPC_USER_AGENT
  --commit           Commit the version bump when --version is provided
  --tag              Create local annotated git tag v<version>
  --force-tag        Create or move local annotated git tag v<version> to HEAD
  --skip-make        Skip \`npm run make\` and artifact verification
  --allow-dirty      Allow running with uncommitted working tree changes
  -h, --help         Show this help text
`);
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(' ')}`);
  }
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

function collectFiles(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, predicate, acc);
    } else if (predicate(fullPath)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function formatSizeMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function verifyMacBundle(expectedVersion) {
  if (process.platform !== 'darwin') {
    return;
  }

  const appBundles = [];
  if (fs.existsSync(OUT_DIR)) {
    for (const entry of fs.readdirSync(OUT_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('nxrpc-darwin-')) continue;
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

function generateReleaseSummary(version, tag, artifacts) {
  const checksumLines = artifacts.map((item) => `${item.sha256}  ${item.filename}`);
  const checksumsPath = path.join(MAKE_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  const artifactBullets = artifacts
    .map((item) => `- \`${item.filename}\` (${formatSizeMb(item.sizeBytes)}) — SHA-256: \`${item.sha256}\``)
    .join('\n');

  const notes = `# nxrpc ${tag}

Nintendo Switch & Nintendo Switch 2 Discord Rich Presence macOS menu bar companion.

## macOS Downloads

${artifactBullets}

> **First-launch note:** Local unsigned/ad-hoc builds may require right-click → **Open** (or **System Settings → Privacy & Security → Open Anyway**) on macOS Gatekeeper.

## Quick Setup

1. Launch **nxrpc** and accept the \`nxapi-znca-api\` disclosure (or configure your own self-hosted attestation URL).
2. Paste your free **\`nxapi-auth\` Public Client ID** (from \`https://nxapi-auth.fancy.org.uk\`) and sign in with your secondary **Watcher Account**.
3. Pick your **Target Profile** from the Watcher Account's friend list.
4. In **Settings**, enter your optional Discord Application IDs for **Nintendo Switch** and **Nintendo Switch 2** so Discord displays the matching console name.

See [README.md](https://github.com/JamesDelfini/nxrpc/blob/${tag}/README.md) and [docs/authentication.md](https://github.com/JamesDelfini/nxrpc/blob/${tag}/docs/authentication.md) for full details.
`;

  const releaseNotesPath = path.join(MAKE_DIR, 'RELEASE_NOTES.md');
  fs.writeFileSync(releaseNotesPath, notes, 'utf8');

  return { checksumsPath, releaseNotesPath };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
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
  runCommand('npm', ['run', 'typecheck']);
  runCommand('npm', ['test']);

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
    console.log('==> Step 6: Building macOS distributables (npm run make)');
    fs.rmSync(MAKE_DIR, { recursive: true, force: true });
    runCommand('npm', ['run', 'make']);

    console.log('==> Step 7: Verifying packaged bundle and artifacts');
    verifyMacBundle(version);

    const artifactPaths = collectFiles(
      MAKE_DIR,
      (filePath) => filePath.endsWith('.dmg') || filePath.endsWith('.zip'),
    ).sort();

    if (artifactPaths.length === 0) {
      throw new Error('No .dmg or .zip artifacts found under out/make.');
    }

    for (const artifactPath of artifactPaths) {
      if (process.platform === 'darwin' && artifactPath.endsWith('.dmg')) {
        runCommand('hdiutil', ['verify', artifactPath]);
      }
      const stat = fs.statSync(artifactPath);
      artifacts.push({
        path: artifactPath,
        filename: path.basename(artifactPath),
        sizeBytes: stat.size,
        sha256: sha256File(artifactPath),
      });
    }

    summaryPaths = generateReleaseSummary(version, tag, artifacts);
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
