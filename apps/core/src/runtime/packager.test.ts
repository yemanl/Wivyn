import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { defaultChannelPaths } from './channels.js';
import { lockDataDirectory } from './lock.js';
import {
  auditBundleClosure,
  installStagedApp,
  OFFICIAL_NODE_22_22_3_ARM64_SHA256,
  stampBundleInfoPlist,
  verifyNodeBinary,
} from './packager.js';

const execFileAsync = promisify(execFile);

async function makeSignedDummyApp(appPath: string, bundleId: string, marker: string): Promise<void> {
  const macosDir = join(appPath, 'Contents', 'MacOS');
  await mkdir(macosDir, { recursive: true });
  await writeFile(
    join(appPath, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>DummyExec</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleName</key><string>Dummy</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>WivynMarker</key><string>${marker}</string>
</dict>
</plist>
`,
  );
  // Copy `/usr/bin/true` as a tiny real Mach-O executable so `codesign --verify --deep --strict` succeeds deterministically.
  const { copyFile } = await import('node:fs/promises');
  const execPath = join(macosDir, 'DummyExec');
  await copyFile('/usr/bin/true', execPath);
  await chmod(execPath, 0o755);
  await execFileAsync('codesign', ['--force', '--sign', '-', appPath]);
}

test('verifyNodeBinary validates pinned arm64 Mach-O SHA-256 and rejects non-Mach-O or mismatched checksum', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-node-verify-'));
  try {
    const pinnedNode = join(homedir(), '.local/share/fnm/node-versions/v22.22.3/installation/bin/node');
    const verified = await verifyNodeBinary(pinnedNode, OFFICIAL_NODE_22_22_3_ARM64_SHA256);
    assert.equal(verified.version, 'v22.22.3');
    assert.equal(verified.sha256, OFFICIAL_NODE_22_22_3_ARM64_SHA256);

    await assert.rejects(
      verifyNodeBinary(pinnedNode, '0'.repeat(64)),
      /node_binary_sha256_mismatch/,
    );

    const scriptNode = join(root, 'fake-node');
    await writeFile(scriptNode, '#!/bin/sh\necho v22.22.3\n', { mode: 0o755 });
    await assert.rejects(
      verifyNodeBinary(scriptNode, 'skip'),
      /node_binary_not_arm64_macho/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('auditBundleClosure and stampBundleInfoPlist enforce self-contained symlinks and numeric CFBundleVersion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-closure-'));
  try {
    const appPath = join(root, 'Wivyn Nightly.app');
    const contents = join(appPath, 'Contents');
    const required = [
      'Resources/bin/node',
      'Resources/core/node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
      'Resources/core/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
      'Resources/core/package.json',
      'Resources/core/dist/main.js',
      'Resources/core/node_modules/@wivyn/protocol/package.json',
      'Resources/core/node_modules/@wivyn/protocol/dist/index.js',
      'Resources/core/node_modules/@earendil-works/pi-ai/dist/providers/anthropic.models.js',
      'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js',
      'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/openai-responses.js',
      'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/google-generative-ai.lazy.js',
      'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js',
    ];
    for (const rel of required) {
      const full = join(contents, rel);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, 'ok');
    }

    // Internal symlink stays valid.
    await symlink(
      join(contents, 'Resources/core/package.json'),
      join(contents, 'Resources/core/internal-link.json'),
    );
    await auditBundleClosure(appPath);

    // External symlink pointing outside Contents/ is rejected.
    const outsideFile = join(root, 'outside.txt');
    await writeFile(outsideFile, 'outside');
    const extLink = join(contents, 'Resources/core/ext-link.txt');
    await symlink(outsideFile, extLink);
    await assert.rejects(auditBundleClosure(appPath), /external_bundle_symlink/);
    await rm(extLink);

    // Broken symlink is rejected.
    const brokenLink = join(contents, 'Resources/core/broken-link.txt');
    await symlink(join(contents, 'Resources/core/missing.txt'), brokenLink);
    await assert.rejects(auditBundleClosure(appPath), /broken_bundle_symlink/);
    await rm(brokenLink);

    await writeFile(
      join(contents, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict></dict></plist>`,
    );
    await assert.rejects(
      stampBundleInfoPlist(appPath, {
        marketingVersion: '0.1.0',
        numericBuildVersion: '0.1.0-nightly.abc',
        channel: 'nightly',
        gitSha: 'abc1234',
        displayVersion: '0.1.0-nightly.20261113.abc1234',
      }),
      /invalid_numeric_cfbundleversion/,
    );
    await stampBundleInfoPlist(appPath, {
      marketingVersion: '0.1.0',
      numericBuildVersion: '107',
      channel: 'nightly',
      gitSha: 'abc1234',
      displayVersion: '0.1.0-nightly.20261113.abc1234',
    });
    const plistXml = await readFile(join(contents, 'Info.plist'), 'utf8');
    assert.match(plistXml, /<string>107<\/string>/);
    assert.match(plistXml, /<string>0\.1\.0-nightly\.20261113\.abc1234<\/string>/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('installStagedApp refuses active target, leaves running Stable untouched when installing Nightly, and rolls back on interrupted swap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-installer-'));
  try {
    const userHome = join(root, 'user');
    const appsDir = join(root, 'Applications');
    const stageV1 = join(root, 'stage-v1', 'Wivyn Nightly.app');
    const stageV2 = join(root, 'stage-v2', 'Wivyn Nightly.app');
    await makeSignedDummyApp(stageV1, 'app.wivyn.Wivyn.nightly', 'v1');
    await makeSignedDummyApp(stageV2, 'app.wivyn.Wivyn.nightly', 'v2');

    const stablePaths = defaultChannelPaths('stable', { userHome });
    const nightlyPaths = defaultChannelPaths('nightly', { userHome });

    // Hold Stable's lock and report Stable as running: installing Nightly must still succeed without touching Stable!
    const releaseStableLock = await lockDataDirectory(stablePaths.dataDirectory);
    try {
      const firstInstall = await installStagedApp({
        stagedAppPath: stageV1,
        channel: 'nightly',
        installDirectory: appsDir,
        userHome,
        checkRunning: async bundleId => bundleId === 'app.wivyn.Wivyn',
      });
      assert.equal(firstInstall.installedPath, join(appsDir, 'Wivyn Nightly.app'));
      assert.match(await readFile(join(firstInstall.installedPath, 'Contents', 'Info.plist'), 'utf8'), /v1/);

      // If Nightly itself is reported running, install refuses without modifying v1.
      await assert.rejects(
        installStagedApp({
          stagedAppPath: stageV2,
          channel: 'nightly',
          installDirectory: appsDir,
          userHome,
          checkRunning: async bundleId => bundleId === 'app.wivyn.Wivyn.nightly',
        }),
        /target_app_running/,
      );

      // If Nightly's Core holds engine.lock, install refuses without modifying v1.
      const releaseNightlyCore = await lockDataDirectory(nightlyPaths.dataDirectory);
      await assert.rejects(
        installStagedApp({
          stagedAppPath: stageV2,
          channel: 'nightly',
          installDirectory: appsDir,
          userHome,
          checkRunning: async () => false,
        }),
        /already locked/,
      );
      await releaseNightlyCore();

      // If swap is interrupted midway, v1 is rolled back intact.
      await assert.rejects(
        installStagedApp({
          stagedAppPath: stageV2,
          channel: 'nightly',
          installDirectory: appsDir,
          userHome,
          checkRunning: async () => false,
          beforeSwap() {
            throw new Error('simulated_install_interruption');
          },
        }),
        /simulated_install_interruption/,
      );
      assert.match(await readFile(join(appsDir, 'Wivyn Nightly.app', 'Contents', 'Info.plist'), 'utf8'), /v1/);

      // Subsequent clean upgrade replaces v1 with v2.
      await installStagedApp({
        stagedAppPath: stageV2,
        channel: 'nightly',
        installDirectory: appsDir,
        userHome,
        checkRunning: async () => false,
      });
      assert.match(await readFile(join(appsDir, 'Wivyn Nightly.app', 'Contents', 'Info.plist'), 'utf8'), /v2/);
    } finally {
      await releaseStableLock();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
