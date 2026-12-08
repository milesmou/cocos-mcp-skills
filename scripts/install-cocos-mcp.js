#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXTENSION_NAME = 'funplay-cocos-mcp';
const BUILTIN_SKILL_NAMES = ['funplay-cocos-mcp-workflow', 'funplay-cocos-ui-composition'];

function normalizePathForCompare(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function toPosixSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

function isLegacyFunplayServerName(name) {
  const clean = String(name || '').trim().replace(/^["']|["']$/g, '');
  return (
    clean === 'funplay_cocos'
    || clean === 'funplay-cocos-mcp'
    || /^cocos-[a-z0-9_-]+-[0-9a-f]{6}$/i.test(clean)
  );
}

function isLegacyFunplayEntryObject(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const url = String(entry.url || entry.serverUrl || '');
  return /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/mcp\/project\/[0-9a-f]{24}\/?$/i.test(url);
}

function discoverCreatorVersions({
  homeDir = os.homedir(),
  creatorVersions = [],
} = {}) {
  if (creatorVersions.length > 0) {
    return Array.from(new Set(creatorVersions.map((v) => String(v).trim().replace(/^v/i, '')).filter(Boolean)));
  }

  const found = new Set();

  // 1. Read Cocos Dashboard editor registry (~/.Cocos/profiles/editor.json)
  const editorJsonPath = path.join(homeDir, '.Cocos', 'profiles', 'editor.json');
  if (fs.existsSync(editorJsonPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(editorJsonPath, 'utf8').replace(/^\uFEFF/, ''));
      const list = Array.isArray(raw?.editor?.Creator3D) ? raw.editor.Creator3D : [];
      for (const item of list) {
        if (item && item.progress === 'finish' && typeof item.version === 'string' && /^3\.8\./.test(item.version.trim())) {
          found.add(item.version.trim());
        }
      }
    } catch {
      // ignore unreadable Dashboard profile
    }
  }

  // 2. Scan existing ~/.CocosCreator/builtin-extensions/<version> directories
  const builtinRoot = path.join(homeDir, '.CocosCreator', 'builtin-extensions');
  if (fs.existsSync(builtinRoot)) {
    try {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && /^3\.8\./.test(entry.name)) {
          found.add(entry.name);
        }
      }
    } catch {
      // ignore scan error
    }
  }

  return Array.from(found).sort();
}

function moveDirectory(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function linkDirectory({ sourcePath, targetPath, dryRun = false, backupRoot = null }) {
  const realSource = fs.realpathSync(sourcePath);
  let existing = null;
  try {
    existing = fs.lstatSync(targetPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (existing) {
    let realTarget = null;
    try {
      realTarget = fs.realpathSync(targetPath);
    } catch {
      realTarget = null;
    }
    if (realTarget && normalizePathForCompare(realTarget) === normalizePathForCompare(realSource)) {
      return { targetPath, sourcePath: realSource, status: 'already-linked', backupPath: null };
    }

    if (!backupRoot) {
      throw new Error(`Path already exists with a different target: ${targetPath}`);
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupRoot, `${path.basename(targetPath)}-${stamp}`);
    if (!dryRun) {
      fs.mkdirSync(backupRoot, { recursive: true });
      moveDirectory(targetPath, backupPath);
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.symlinkSync(realSource, targetPath, process.platform === 'win32' ? 'junction' : 'dir');
    }
    return { targetPath, sourcePath: realSource, status: dryRun ? 'would-replace' : 'replaced', backupPath };
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.symlinkSync(realSource, targetPath, process.platform === 'win32' ? 'junction' : 'dir');
  }
  return { targetPath, sourcePath: realSource, status: dryRun ? 'would-link' : 'linked', backupPath: null };
}

function installGlobalExtension({
  repository,
  homeDir = os.homedir(),
  creatorVersions = [],
  dryRun = false,
} = {}) {
  const extensionSource = path.join(repository, 'cocos-mcp', EXTENSION_NAME);
  fs.accessSync(path.join(extensionSource, 'package.json'), fs.constants.R_OK);

  const versions = discoverCreatorVersions({ homeDir, creatorVersions });
  if (versions.length === 0) {
    return {
      installed: [],
      warning: 'No Cocos Creator 3.8.x installation detected. Pass --creator-version <version> to install globally.',
    };
  }

  const backupRoot = path.join(repository, '.work', 'extension-backups');
  const installed = versions.map((version) => {
    const targetPath = path.join(homeDir, '.CocosCreator', 'builtin-extensions', version, EXTENSION_NAME);
    const result = linkDirectory({
      sourcePath: extensionSource,
      targetPath,
      dryRun,
      backupRoot: path.join(backupRoot, version),
    });
    return { creatorVersion: version, ...result };
  });

  return { installed, warning: null };
}

function installBuiltinSkills({
  repository,
  homeDir = os.homedir(),
  dryRun = false,
  updateSkills = false,
} = {}) {
  const extensionSource = path.join(repository, 'cocos-mcp', EXTENSION_NAME);
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionSource, 'package.json'), 'utf8'));
  const extensionVersion = manifest.version || '0.7.9';
  const {
    getBuiltInProjectSkillState,
    updateBuiltInProjectSkill,
  } = require(path.join(extensionSource, 'lib', 'project-skills.js'));

  const results = [];
  for (const skillName of BUILTIN_SKILL_NAMES) {
    const state = getBuiltInProjectSkillState(homeDir, {
      clientId: 'codex',
      skillName,
      extensionVersion,
    });

    if (dryRun) {
      results.push({
        skillName,
        status: state.installed ? (updateSkills ? 'would-update' : 'already-installed') : 'would-install',
        path: state.skillPath || path.join(homeDir, '.agents', 'skills', skillName, 'SKILL.md'),
      });
      continue;
    }

    const actionResult = updateBuiltInProjectSkill(homeDir, {
      clientId: 'codex',
      skillName,
      extensionVersion,
      onlyIfMissing: !updateSkills,
      allowModifiedOverwrite: false,
    });
    results.push({
      skillName,
      status: actionResult?.status || (actionResult?.updated ? 'updated' : 'kept'),
      path: actionResult?.skillPath || state.skillPath || path.join(homeDir, '.agents', 'skills', skillName, 'SKILL.md'),
    });
  }
  return results;
}

function migrateCodexConfig({ codexConfigPath, nodeCommand, entryPath, dryRun = false }) {
  if (!fs.existsSync(codexConfigPath)) {
    return { client: 'codex', path: codexConfigPath, status: 'skipped-missing', removed: [] };
  }

  const original = fs.readFileSync(codexConfigPath, 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.split(/\r?\n/);

  const removed = [];
  const keptLines = [];
  let skipSection = false;
  let hadCocosMcp = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const headerMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (headerMatch) {
      const header = headerMatch[1].trim();
      const mcpMatch = header.match(/^mcp_servers\.([^.]+)(?:\..+)?$/);
      if (mcpMatch) {
        const serverName = mcpMatch[1].trim().replace(/^["']|["']$/g, '');
        if (isLegacyFunplayServerName(serverName)) {
          skipSection = true;
          if (!removed.includes(serverName)) removed.push(serverName);
          continue;
        }
        if (serverName === 'cocos-mcp') {
          skipSection = true;
          hadCocosMcp = true;
          continue;
        }
      }
      skipSection = false;
    }

    if (!skipSection) {
      keptLines.push(line);
    }
  }

  // Trim excessive trailing blank lines before appending clean cocos-mcp block
  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === '') {
    keptLines.pop();
  }

  const block = [
    '[mcp_servers.cocos-mcp]',
    `command = ${JSON.stringify(toPosixSlashes(nodeCommand))}`,
    `args = [${JSON.stringify(toPosixSlashes(entryPath))}]`,
  ];

  const nextContent = `${keptLines.join(eol)}${keptLines.length ? `${eol}${eol}` : ''}${block.join(eol)}${eol}`;
  const changed = nextContent !== original;

  if (changed && !dryRun) {
    fs.writeFileSync(codexConfigPath, nextContent, 'utf8');
  }

  return {
    client: 'codex',
    path: codexConfigPath,
    status: !changed ? 'up-to-date' : (dryRun ? 'would-update' : (hadCocosMcp ? 'updated' : 'registered')),
    removed,
  };
}

function migrateJsonMcpMap(mapObj, { nodeCommand, entryPath }) {
  const removed = [];
  for (const key of Object.keys(mapObj)) {
    if (key === 'cocos-mcp') continue;
    if (isLegacyFunplayServerName(key) || isLegacyFunplayEntryObject(mapObj[key])) {
      delete mapObj[key];
      removed.push(key);
    }
  }

  const desired = {
    command: toPosixSlashes(nodeCommand),
    args: [toPosixSlashes(entryPath)],
  };
  const prev = mapObj['cocos-mcp'];
  const alreadyMatches = Boolean(
    prev
    && prev.command === desired.command
    && Array.isArray(prev.args)
    && prev.args.length === 1
    && prev.args[0] === desired.args[0]
    && !prev.url
    && !prev.serverUrl
  );
  mapObj['cocos-mcp'] = desired;
  return { removed, changed: removed.length > 0 || !alreadyMatches, hadExisting: Boolean(prev) };
}

function migrateAntigravityConfig({ configPath, nodeCommand, entryPath, dryRun = false }) {
  if (!fs.existsSync(configPath)) {
    return { client: 'antigravity', path: configPath, status: 'skipped-missing', removed: [] };
  }

  const rawText = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in ${configPath}`);
  }
  if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) {
    parsed.mcpServers = {};
  }

  const { removed, changed, hadExisting } = migrateJsonMcpMap(parsed.mcpServers, { nodeCommand, entryPath });
  if (changed && !dryRun) {
    fs.writeFileSync(configPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  }

  return {
    client: 'antigravity',
    path: configPath,
    status: !changed ? 'up-to-date' : (dryRun ? 'would-update' : (hadExisting ? 'updated' : 'registered')),
    removed,
  };
}

function migrateClaudeCodeConfig({ configPath, nodeCommand, entryPath, dryRun = false }) {
  if (!fs.existsSync(configPath)) {
    return { client: 'claude-code', path: configPath, status: 'skipped-missing', removed: [] };
  }

  const rawText = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in ${configPath}`);
  }
  if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) {
    parsed.mcpServers = {};
  }

  const top = migrateJsonMcpMap(parsed.mcpServers, { nodeCommand, entryPath });
  const removed = [...top.removed];
  let projectChanged = false;

  if (parsed.projects && typeof parsed.projects === 'object' && !Array.isArray(parsed.projects)) {
    for (const [projPath, projCfg] of Object.entries(parsed.projects)) {
      const servers = projCfg?.mcpServers;
      if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
      for (const key of Object.keys(servers)) {
        if (isLegacyFunplayServerName(key) || isLegacyFunplayEntryObject(servers[key])) {
          delete servers[key];
          removed.push(`${projPath}:${key}`);
          projectChanged = true;
        }
      }
    }
  }

  const changed = top.changed || projectChanged;
  if (changed && !dryRun) {
    fs.writeFileSync(configPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  }

  return {
    client: 'claude-code',
    path: configPath,
    status: !changed ? 'up-to-date' : (dryRun ? 'would-update' : (top.hadExisting ? 'updated' : 'registered')),
    removed,
  };
}

function configureClients({
  homeDir = os.homedir(),
  codexHome = process.env.CODEX_HOME || path.join(homeDir, '.codex'),
  nodeCommand = process.execPath,
  entryPath,
  dryRun = false,
}) {
  return [
    migrateCodexConfig({
      codexConfigPath: path.join(codexHome, 'config.toml'),
      nodeCommand,
      entryPath,
      dryRun,
    }),
    migrateAntigravityConfig({
      configPath: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      nodeCommand,
      entryPath,
      dryRun,
    }),
    migrateClaudeCodeConfig({
      configPath: path.join(homeDir, '.claude.json'),
      nodeCommand,
      entryPath,
      dryRun,
    }),
  ];
}

function installCocosMcp({
  repository = path.resolve(__dirname, '..'),
  homeDir = os.homedir(),
  codexHome = path.join(homeDir, '.codex'),
  mcpRoot = path.join(homeDir, '.agents', 'mcp'),
  nodeCommand = process.execPath,
  creatorVersions = [],
  dryRun = false,
  skipExtension = false,
  skipSkills = false,
  skipClients = false,
  updateSkills = false,
} = {}) {
  const sourcePath = fs.realpathSync(path.join(repository, 'cocos-mcp'));
  const installPath = path.resolve(mcpRoot, 'cocos-mcp');
  const entryPath = path.join(installPath, 'index.mjs');
  fs.accessSync(path.join(sourcePath, 'index.mjs'), fs.constants.R_OK);

  const routerLink = linkDirectory({
    sourcePath,
    targetPath: installPath,
    dryRun,
  });

  const globalExtension = skipExtension
    ? { installed: [], skipped: true }
    : installGlobalExtension({ repository, homeDir, creatorVersions, dryRun });

  const skills = skipSkills
    ? []
    : installBuiltinSkills({ repository, homeDir, dryRun, updateSkills });

  const clients = skipClients
    ? []
    : configureClients({ homeDir, codexHome, nodeCommand, entryPath, dryRun });

  const normalizedEntry = toPosixSlashes(entryPath);
  const normalizedNode = toPosixSlashes(nodeCommand);
  return {
    dryRun,
    router: {
      installPath,
      sourcePath,
      entryPath,
      status: routerLink.status,
    },
    globalExtension,
    skills,
    clients,
    clientSnippets: {
      codexToml: `[mcp_servers.cocos-mcp]\ncommand = ${JSON.stringify(normalizedNode)}\nargs = [${JSON.stringify(normalizedEntry)}]`,
      antigravityJson: {
        mcpServers: {
          'cocos-mcp': {
            command: normalizedNode,
            args: [normalizedEntry],
          },
        },
      },
      claudeCodeCommand: `claude mcp add --scope user --transport stdio cocos-mcp -- "${normalizedNode}" "${normalizedEntry}"`,
    },
  };
}

function parseCliArgs(argv) {
  const options = {
    dryRun: false,
    skipExtension: false,
    skipSkills: false,
    skipClients: false,
    updateSkills: false,
    creatorVersions: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--skip-extension') {
      options.skipExtension = true;
    } else if (arg === '--skip-skills') {
      options.skipSkills = true;
    } else if (arg === '--skip-clients') {
      options.skipClients = true;
    } else if (arg === '--update-skills') {
      options.updateSkills = true;
    } else if (arg === '--creator-version') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --creator-version');
      }
      options.creatorVersions.push(value);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/install-cocos-mcp.js [--dry-run] [--creator-version <ver>] [--update-skills] [--skip-extension] [--skip-skills] [--skip-clients]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

if (require.main === module) {
  try {
    const cliOptions = parseCliArgs(process.argv.slice(2));
    if (process.env.CODEX_HOME) {
      cliOptions.codexHome = process.env.CODEX_HOME;
    }
    console.log(JSON.stringify(installCocosMcp(cliOptions), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  configureClients,
  discoverCreatorVersions,
  installCocosMcp,
  isLegacyFunplayServerName,
  migrateAntigravityConfig,
  migrateClaudeCodeConfig,
  migrateCodexConfig,
};
