import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

const { installCocosMcp } = require(path.join(repoRoot, 'scripts', 'install-cocos-mcp.js'));

test('installCocosMcp cleans legacy Funplay entries, replaces global extension, and is idempotent', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-mcp-install-'));
  const backupCleanupTargets = [];

  try {
    // 1. Seed Dashboard editor registry + legacy global extension directory
    const profilesDir = path.join(tmpHome, '.Cocos', 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(
      path.join(profilesDir, 'editor.json'),
      JSON.stringify({
        editor: {
          Creator3D: [{ version: '3.8.8', progress: 'finish', file: 'C:\\CocosCreator.exe' }],
        },
      }),
      'utf8'
    );

    const legacyExtDir = path.join(tmpHome, '.CocosCreator', 'builtin-extensions', '3.8.8', 'funplay-cocos-mcp');
    fs.mkdirSync(legacyExtDir, { recursive: true });
    fs.writeFileSync(path.join(legacyExtDir, 'package.json'), JSON.stringify({ name: 'funplay-cocos-mcp', version: '0.7.6' }), 'utf8');

    // 2. Seed Codex config.toml with legacy Funplay entries + unrelated MCP
    const codexDir = path.join(tmpHome, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const codexConfigPath = path.join(codexDir, 'config.toml');
    const originalCodex = [
      'model = "gpt-test"',
      '',
      '[mcp_servers.spine-mcp]',
      'command = "node"',
      'args = ["spine.js"]',
      '',
      '[mcp_servers.cocos-mygame-bfd70d]',
      'url = "http://127.0.0.1:21864/mcp/project/bfd70d2800d7f981d94461c4/"',
      '',
      '[mcp_servers.funplay_cocos]',
      'url = "http://127.0.0.1:8765/"',
      '',
    ].join('\n');
    fs.writeFileSync(codexConfigPath, originalCodex, 'utf8');

    // 3. Seed Antigravity mcp_config.json
    const agyDir = path.join(tmpHome, '.gemini', 'config');
    fs.mkdirSync(agyDir, { recursive: true });
    const agyConfigPath = path.join(agyDir, 'mcp_config.json');
    fs.writeFileSync(
      agyConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            'other-mcp': { command: 'node', args: ['other.js'] },
            'cocos-kezhan-919413': { url: 'http://127.0.0.1:20755/mcp/project/919413f3f4998b880f2f806b/' },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    // 4. Seed Claude Code .claude.json with top-level & project-level legacy entries
    const claudePath = path.join(tmpHome, '.claude.json');
    fs.writeFileSync(
      claudePath,
      JSON.stringify(
        {
          mcpServers: {
            funplay_cocos: { type: 'http', url: 'http://127.0.0.1:8765/' },
            keep_me: { command: 'node', args: ['keep.js'] },
          },
          projects: {
            'D:/Games/Demo': {
              mcpServers: {
                'cocos-demo-1234ab': { url: 'http://127.0.0.1:23456/mcp/project/1234ab000000000000000000/' },
                local_other: { command: 'node', args: ['local.js'] },
              },
            },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    // Dry-run must not modify any files
    const dryResult = installCocosMcp({
      repository: repoRoot,
      homeDir: tmpHome,
      codexHome: codexDir,
      nodeCommand: 'node',
      dryRun: true,
    });
    assert.equal(dryResult.router.status, 'would-link');
    assert.equal(dryResult.globalExtension.installed[0].status, 'would-replace');
    assert.deepEqual(dryResult.clients.find((c) => c.client === 'codex').removed, ['cocos-mygame-bfd70d', 'funplay_cocos']);
    assert.equal(fs.readFileSync(codexConfigPath, 'utf8'), originalCodex);

    // Real install
    const result = installCocosMcp({
      repository: repoRoot,
      homeDir: tmpHome,
      codexHome: codexDir,
      nodeCommand: 'node',
      dryRun: false,
    });
    assert.equal(result.router.status, 'linked');
    assert.equal(result.globalExtension.installed[0].status, 'replaced');
    if (result.globalExtension.installed[0].backupPath) {
      backupCleanupTargets.push(result.globalExtension.installed[0].backupPath);
    }

    // Verify Codex config
    const nextCodex = fs.readFileSync(codexConfigPath, 'utf8');
    assert.ok(nextCodex.includes('[mcp_servers.spine-mcp]'));
    assert.ok(nextCodex.includes('[mcp_servers.cocos-mcp]'));
    assert.ok(!nextCodex.includes('cocos-mygame-bfd70d'));
    assert.ok(!nextCodex.includes('funplay_cocos'));

    // Verify Antigravity config
    const nextAgy = JSON.parse(fs.readFileSync(agyConfigPath, 'utf8'));
    assert.ok(nextAgy.mcpServers['other-mcp']);
    assert.ok(nextAgy.mcpServers['cocos-mcp']);
    assert.equal(nextAgy.mcpServers['cocos-kezhan-919413'], undefined);

    // Verify Claude Code config
    const nextClaude = JSON.parse(fs.readFileSync(claudePath, 'utf8'));
    assert.ok(nextClaude.mcpServers.keep_me);
    assert.ok(nextClaude.mcpServers['cocos-mcp']);
    assert.equal(nextClaude.mcpServers.funplay_cocos, undefined);
    assert.ok(nextClaude.projects['D:/Games/Demo'].mcpServers.local_other);
    assert.equal(nextClaude.projects['D:/Games/Demo'].mcpServers['cocos-demo-1234ab'], undefined);

    // Verify skills installed
    assert.ok(fs.existsSync(path.join(tmpHome, '.agents', 'skills', 'funplay-cocos-mcp-workflow', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(tmpHome, '.agents', 'skills', 'funplay-cocos-ui-composition', 'SKILL.md')));

    // Idempotent second run
    const second = installCocosMcp({
      repository: repoRoot,
      homeDir: tmpHome,
      codexHome: codexDir,
      nodeCommand: 'node',
      dryRun: false,
    });
    assert.equal(second.router.status, 'already-linked');
    assert.equal(second.globalExtension.installed[0].status, 'already-linked');
    for (const client of second.clients) {
      assert.equal(client.status, 'up-to-date');
      assert.deepEqual(client.removed, []);
    }
  } finally {
    for (const backup of backupCleanupTargets) {
      fs.rmSync(backup, { recursive: true, force: true });
    }
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
