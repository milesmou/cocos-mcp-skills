import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_FIXED_PORT = 8765;
export const MAX_PORT_FALLBACK_ATTEMPTS = 20;
export const DEFAULT_PROBE_TIMEOUT_MS = 800;

export function normalizeProjectIdentityPath(projectPath) {
  const normalized = path.resolve(String(projectPath || process.cwd())).replace(/\\/g, '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function getProjectIdentity(projectPath) {
  return crypto
    .createHash('sha256')
    .update(`funplay-cocos-mcp:${normalizeProjectIdentityPath(projectPath)}`)
    .digest('hex')
    .slice(0, 24);
}

export function getProjectPort(projectPath) {
  return 20000 + (parseInt(getProjectIdentity(projectPath).slice(0, 8), 16) % 10000);
}

export function buildScopedEndpoint({ host = DEFAULT_HOST, port, projectIdentity }) {
  return `http://${host}:${port}/mcp/project/${projectIdentity}/`;
}

export function isCocosProjectDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return false;
    const assetsStat = fs.statSync(path.join(dirPath, 'assets'));
    if (!assetsStat.isDirectory()) return false;
    return (
      fs.existsSync(path.join(dirPath, 'package.json'))
      || fs.existsSync(path.join(dirPath, 'settings'))
      || fs.existsSync(path.join(dirPath, 'funplay-cocos-mcp.config.json'))
    );
  } catch {
    return false;
  }
}

export function findCocosProjectRoot(startPath) {
  if (!startPath || typeof startPath !== 'string') return null;
  let current;
  try {
    const resolved = path.resolve(startPath);
    const stat = fs.statSync(resolved);
    current = stat.isDirectory() ? resolved : path.dirname(resolved);
  } catch {
    return null;
  }

  while (true) {
    if (isCocosProjectDir(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function readProjectMcpConfig(projectPath) {
  const resolved = path.resolve(projectPath);
  const configPath = path.join(resolved, 'funplay-cocos-mcp.config.json');
  let raw = null;
  if (fs.existsSync(configPath)) {
    try {
      raw = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      raw = null;
    }
  }

  const host = typeof raw?.host === 'string' && raw.host.trim() ? raw.host.trim() : DEFAULT_HOST;
  const portMode = raw?.portMode === 'fixed' ? 'fixed' : 'project';
  const rawPort = Number(raw?.port);
  const validPort = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : null;
  const derivedPort = getProjectPort(resolved);
  const preferredPort = portMode === 'fixed' ? (validPort ?? DEFAULT_FIXED_PORT) : derivedPort;

  return {
    configPath,
    hasConfigFile: Boolean(raw),
    host,
    portMode,
    preferredPort,
    derivedPort,
    configuredPort: validPort,
  };
}

export function probeHealth({ host = DEFAULT_HOST, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: host,
        port,
        path: '/health',
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            resolve({ ok: false, host, port, statusCode: res.statusCode || 0, error: `HTTP ${res.statusCode}` });
            return;
          }
          try {
            const data = JSON.parse(body);
            if (data && data.ok === true) {
              resolve({ ok: true, host, port, statusCode: 200, data });
              return;
            }
            resolve({ ok: false, host, port, statusCode: 200, error: 'Invalid health payload' });
          } catch (error) {
            resolve({ ok: false, host, port, statusCode: 200, error: error.message });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Health probe timed out'));
    });
    req.on('error', (error) => {
      resolve({ ok: false, host, port, error: error.code || error.message });
    });
    req.end();
  });
}

function matchesProjectIdentity(healthData, projectIdentity) {
  if (!healthData || typeof healthData !== 'object') return false;
  const reportedId = healthData.projectIdentity || healthData.context?.project_id || '';
  return reportedId === projectIdentity;
}

export async function resolveProjectEndpoint(projectPath, options = {}) {
  const resolvedPath = path.resolve(projectPath);
  const projectIdentity = getProjectIdentity(resolvedPath);
  const config = readProjectMcpConfig(resolvedPath);
  const host = options.host || config.host;
  const preferredPort = options.port || config.preferredPort;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxFallbackAttempts = options.maxFallbackAttempts ?? MAX_PORT_FALLBACK_ATTEMPTS;

  const firstProbe = await probeHealth({ host, port: preferredPort, timeoutMs });
  if (firstProbe.ok && matchesProjectIdentity(firstProbe.data, projectIdentity)) {
    return {
      online: true,
      projectPath: resolvedPath,
      projectName: firstProbe.data.projectName || path.basename(resolvedPath),
      projectIdentity,
      host,
      port: preferredPort,
      preferredPort,
      isFallbackPort: false,
      url: buildScopedEndpoint({ host, port: preferredPort, projectIdentity }),
      health: firstProbe.data,
      context: firstProbe.data.context || null,
    };
  }

  if (maxFallbackAttempts > 0) {
    const batchSize = 5;
    for (let offset = 1; offset <= maxFallbackAttempts; offset += batchSize) {
      const ports = [];
      for (let i = 0; i < batchSize && offset + i <= maxFallbackAttempts; i += 1) {
        const candidate = preferredPort + offset + i;
        if (candidate <= 65535) {
          ports.push(candidate);
        }
      }
      const results = await Promise.all(
        ports.map((port) => probeHealth({ host, port, timeoutMs }))
      );
      const hit = results.find((res) => res.ok && matchesProjectIdentity(res.data, projectIdentity));
      if (hit) {
        return {
          online: true,
          projectPath: resolvedPath,
          projectName: hit.data.projectName || path.basename(resolvedPath),
          projectIdentity,
          host,
          port: hit.port,
          preferredPort,
          isFallbackPort: true,
          url: buildScopedEndpoint({ host, port: hit.port, projectIdentity }),
          health: hit.data,
          context: hit.data.context || null,
        };
      }
    }
  }

  return {
    online: false,
    projectPath: resolvedPath,
    projectName: path.basename(resolvedPath),
    projectIdentity,
    host,
    port: preferredPort,
    preferredPort,
    isFallbackPort: false,
    url: buildScopedEndpoint({ host, port: preferredPort, projectIdentity }),
    health: null,
    context: null,
    error: firstProbe.ok
      ? `Port ${preferredPort} is occupied by another project (${firstProbe.data.projectName || firstProbe.data.projectIdentity || 'unknown'}).`
      : `Funplay MCP server is not responding on ${host}:${preferredPort} (${firstProbe.error || 'offline'}).`,
  };
}

export function extractProcessProjectPath(commandLine) {
  if (!commandLine || typeof commandLine !== 'string') return null;
  const args = commandLine.match(/(?:[^\s"]|"[^"]*")+/g)?.map((arg) => arg.replaceAll('"', '')) ?? [];
  const index = args.findIndex((arg) => /^--(?:project|path)(?:=|$)/i.test(arg));
  if (index < 0) return null;
  const value = args[index].includes('=')
    ? args[index].slice(args[index].indexOf('=') + 1)
    : args[index + 1];
  return value && path.isAbsolute(value) ? value : null;
}

export async function listRunningCreatorProjects() {
  if (process.platform !== 'win32') {
    return [];
  }

  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'CocosCreator.exe' OR Name = 'CocosCreator3D.exe'" |
  Select-Object ProcessId, CommandLine)
ConvertTo-Json -InputObject $rows -Compress`;

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 6000 }
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const seen = new Map();
    for (const row of rows) {
      const projectPath = extractProcessProjectPath(row?.CommandLine);
      if (!projectPath) continue;
      const key = normalizeProjectIdentityPath(projectPath);
      if (!seen.has(key)) {
        seen.set(key, {
          projectPath: path.resolve(projectPath),
          pids: [],
        });
      }
      if (row.ProcessId) {
        seen.get(key).pids.push(row.ProcessId);
      }
    }
    return Array.from(seen.values());
  } catch {
    return [];
  }
}

export function readDashboardProjects(profilesDir = path.join(os.homedir(), '.Cocos', 'profiles')) {
  const filePath = path.join(profilesDir, 'project.json');
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    const projects = raw?.map && typeof raw.map === 'object' && !Array.isArray(raw.map)
      ? raw.map
      : raw?.projects;
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return [];
    return Object.entries(projects).map(([projectPath, info]) => ({
      projectPath: path.resolve(projectPath),
      name: info?.name || path.basename(projectPath),
      version: info?.version || null,
      type: info?.type || null,
    }));
  } catch {
    return [];
  }
}

export async function discoverProjects(options = {}) {
  const {
    extraPaths = [],
    profilesDir,
    probeOfflineFallbacks = false,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  } = options;

  const [runningList, dashboardList] = await Promise.all([
    options.skipProcessLookup ? Promise.resolve([]) : listRunningCreatorProjects(),
    Promise.resolve(options.skipDashboard ? [] : readDashboardProjects(profilesDir)),
  ]);

  const byKey = new Map();
  const upsert = (projectPath, patch) => {
    if (!projectPath || typeof projectPath !== 'string') return;
    const resolved = path.resolve(projectPath);
    const key = normalizeProjectIdentityPath(resolved);
    const existing = byKey.get(key) || {
      projectPath: resolved,
      name: path.basename(resolved),
      version: null,
      type: null,
      running: false,
      pids: [],
      sources: [],
    };
    const nextSources = new Set(existing.sources);
    if (patch.source) nextSources.add(patch.source);
    byKey.set(key, {
      ...existing,
      ...patch,
      pids: patch.pids ? Array.from(new Set([...existing.pids, ...patch.pids])) : existing.pids,
      sources: Array.from(nextSources),
    });
  };

  for (const item of dashboardList) {
    upsert(item.projectPath, {
      name: item.name,
      version: item.version,
      type: item.type,
      source: 'dashboard',
    });
  }

  for (const item of runningList) {
    upsert(item.projectPath, {
      running: true,
      pids: item.pids,
      source: 'process',
    });
  }

  for (const rawPath of extraPaths) {
    const root = findCocosProjectRoot(rawPath) || (isCocosProjectDir(rawPath) ? path.resolve(rawPath) : null);
    if (root) {
      upsert(root, { source: 'workspace' });
    }
  }

  const candidates = Array.from(byKey.values()).filter((entry) => {
    try {
      return fs.existsSync(entry.projectPath);
    } catch {
      return false;
    }
  });

  const probed = await Promise.all(
    candidates.map(async (entry) => {
      const resolution = await resolveProjectEndpoint(entry.projectPath, {
        timeoutMs,
        maxFallbackAttempts: entry.running || probeOfflineFallbacks ? MAX_PORT_FALLBACK_ATTEMPTS : 0,
      });
      return {
        ...entry,
        name: resolution.projectName || entry.name,
        projectIdentity: resolution.projectIdentity,
        online: resolution.online,
        url: resolution.url,
        port: resolution.port,
        preferredPort: resolution.preferredPort,
        isFallbackPort: resolution.isFallbackPort,
        context: resolution.context,
      };
    })
  );

  probed.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.running !== b.running) return a.running ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return probed;
}
