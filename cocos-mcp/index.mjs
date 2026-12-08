#!/usr/bin/env node

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PROBE_TIMEOUT_MS,
  discoverProjects,
  findCocosProjectRoot,
  isCocosProjectDir,
  normalizeProjectIdentityPath,
  resolveProjectEndpoint,
} from './discovery.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PROTOCOL_VERSION = '2025-11-25';
const DEFAULT_TIMEOUT_MS = 120_000;
const ACCEPT_HEADER = 'application/json, text/event-stream';
const DEFAULT_CACHE_FILE = path.join(os.homedir(), '.agents', 'mcp', 'cocos-mcp', 'tool-cache.json');

export const ROUTER_TOOLS = [
  {
    name: 'cocos_mcp_status',
    description: 'Inspect the active Cocos project bound to this cocos-mcp router session, its resolved Funplay MCP URL, online status, and cached tool count.',
    inputSchema: {
      type: 'object',
      properties: {
        refresh: {
          type: 'boolean',
          description: 'Re-probe the bound project health endpoint before returning status (default true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cocos_mcp_list_projects',
    description: 'List Cocos Creator projects discovered from running editor processes, Cocos Dashboard registry, and the current workspace, together with their Funplay MCP online status.',
    inputSchema: {
      type: 'object',
      properties: {
        probeOfflineFallbacks: {
          type: 'boolean',
          description: 'Also scan fallback ports for projects without a detected running editor process (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cocos_mcp_select_project',
    description: 'Switch the target Cocos Creator project for this cocos-mcp session by absolute project path or unique project name. Resets the upstream session and refreshes tools.',
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Absolute path to a Cocos Creator project root, or a project name returned by cocos_mcp_list_projects.',
        },
        requireOnline: {
          type: 'boolean',
          description: 'Fail if the selected project Funplay MCP server is currently offline (default false).',
        },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
];

const ROUTER_TOOL_NAMES = new Set(ROUTER_TOOLS.map((tool) => tool.name));

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function getRequestId(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.prototype.hasOwnProperty.call(value, 'id') ? value.id : null;
}

function isNotification(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && typeof value.method === 'string'
    && !Object.prototype.hasOwnProperty.call(value, 'id')
  );
}

function makeToolResult(payload, { isError = false } = {}) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(payload && typeof payload === 'object' ? { structuredContent: payload } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

function parseSseOrJson(body) {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  for (let i = dataLines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(dataLines[i]);
    } catch {
      // continue scanning previous data events
    }
  }
  throw new Error('Upstream response was neither JSON nor valid SSE JSON payload.');
}

export function postJsonRpc(urlText, payloadObject, { timeoutMs = DEFAULT_TIMEOUT_MS, sessionId = '' } = {}) {
  const endpoint = new URL(urlText);
  const body = JSON.stringify(payloadObject);
  const client = endpoint.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = client.request(
      endpoint,
      {
        method: 'POST',
        headers: {
          Accept: ACCEPT_HEADER,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: text,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Upstream HTTP request timed out after ${Math.round(timeoutMs / 1000)}s.`));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function loadToolCache(cacheFile) {
  if (!cacheFile) return [];
  try {
    if (!fs.existsSync(cacheFile)) return [];
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    return Array.isArray(parsed?.tools) ? parsed.tools : [];
  } catch {
    return [];
  }
}

function saveToolCache(cacheFile, tools, meta = {}) {
  if (!cacheFile || !Array.isArray(tools) || tools.length === 0) return;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmpPath = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify(
        {
          updatedAt: new Date().toISOString(),
          ...meta,
          tools,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.renameSync(tmpPath, cacheFile);
  } catch {
    // non-fatal cache write error
  }
}

export function createCocosMcpRouter(options = {}) {
  const version = readPackageVersion();
  const cwd = path.resolve(options.cwd || process.cwd());
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const cacheFile = options.cacheFile === null ? null : (options.cacheFile || DEFAULT_CACHE_FILE);
  const profilesDir = options.profilesDir;
  const skipProcessLookup = Boolean(options.skipProcessLookup);
  const skipDashboard = Boolean(options.skipDashboard);
  const emitNotification = typeof options.onNotification === 'function' ? options.onNotification : () => {};

  const state = {
    clientProtocolVersion: DEFAULT_PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: 'cocos-mcp-client', version: '0.0.0' },
    selectedProjectPath: options.initialProject ? path.resolve(options.initialProject) : null,
    selectionSource: options.initialProject ? 'arg' : null,
    activeResolution: null,
    upstreamSessionId: '',
    upstreamInstanceId: '',
    upstreamInitializedUrl: '',
    upstreamInitializeResult: null,
    cachedUpstreamTools: loadToolCache(cacheFile),
    lastToolNamesSignature: '',
    nextInternalId: 1,
  };

  function resetUpstreamSession() {
    state.upstreamSessionId = '';
    state.upstreamInstanceId = '';
    state.upstreamInitializedUrl = '';
    state.upstreamInitializeResult = null;
  }

  function autoDetectWorkspaceProject() {
    return findCocosProjectRoot(cwd);
  }

  function getBoundProjectPath() {
    if (state.selectedProjectPath) {
      return state.selectedProjectPath;
    }
    const detected = autoDetectWorkspaceProject();
    if (detected) {
      state.selectedProjectPath = detected;
      state.selectionSource = 'cwd';
      return detected;
    }
    return null;
  }

  async function resolveCurrentProject({ forceProbe = false } = {}) {
    const projectPath = getBoundProjectPath();
    if (!projectPath) {
      state.activeResolution = null;
      return null;
    }

    if (!forceProbe && state.activeResolution && state.activeResolution.online) {
      if (normalizeProjectIdentityPath(state.activeResolution.projectPath) === normalizeProjectIdentityPath(projectPath)) {
        return state.activeResolution;
      }
    }

    const resolution = await resolveProjectEndpoint(projectPath, {
      timeoutMs: probeTimeoutMs,
    });
    const prevInstanceId = state.upstreamInstanceId;
    const nextInstanceId = resolution.context?.instance_id || '';
    if (
      state.upstreamInitializedUrl
      && (state.upstreamInitializedUrl !== resolution.url || (prevInstanceId && nextInstanceId && prevInstanceId !== nextInstanceId))
    ) {
      resetUpstreamSession();
    }
    state.activeResolution = resolution;
    return resolution;
  }

  async function sendUpstream(urlText, payload) {
    const response = await postJsonRpc(urlText, payload, {
      timeoutMs,
      sessionId: state.upstreamSessionId,
    });

    const nextSessionId = response.headers['mcp-session-id'];
    if (typeof nextSessionId === 'string' && nextSessionId) {
      state.upstreamSessionId = nextSessionId;
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      const detail = response.body.trim() ? `: ${response.body.trim()}` : '';
      throw new Error(`Funplay MCP server returned HTTP ${response.statusCode}${detail}`);
    }

    if (!response.body.trim()) {
      return null;
    }

    return parseSseOrJson(response.body);
  }

  async function ensureUpstreamInitialized({ forceProbe = false } = {}) {
    const resolution = await resolveCurrentProject({ forceProbe });
    if (!resolution) {
      return {
        ok: false,
        reason: 'no_project',
        message: `No Cocos Creator project bound for current workspace (${cwd}). Call cocos_mcp_list_projects and cocos_mcp_select_project to choose a target project.`,
      };
    }

    if (!resolution.online) {
      return {
        ok: false,
        reason: 'offline',
        resolution,
        message: `${resolution.error || 'Target Funplay MCP server is offline.'} Open ${resolution.projectPath} in Cocos Creator with Funplay MCP enabled, or call cocos_mcp_select_project to switch.`,
      };
    }

    const currentInstanceId = resolution.context?.instance_id || '';
    const alreadyInitialized = Boolean(
      state.upstreamInitializedUrl === resolution.url
      && (!currentInstanceId || state.upstreamInstanceId === currentInstanceId)
    );

    if (!alreadyInitialized) {
      resetUpstreamSession();
      const initId = `cocos-mcp-init-${state.nextInternalId++}`;
      const initReply = await sendUpstream(resolution.url, {
        jsonrpc: '2.0',
        id: initId,
        method: 'initialize',
        params: {
          protocolVersion: state.clientProtocolVersion || DEFAULT_PROTOCOL_VERSION,
          capabilities: state.clientCapabilities || {},
          clientInfo: {
            name: 'cocos-mcp-router',
            version,
          },
        },
      });

      if (initReply?.error) {
        throw new Error(`Upstream initialize failed: ${initReply.error.message || JSON.stringify(initReply.error)}`);
      }

      state.upstreamInitializeResult = initReply?.result || null;
      state.upstreamInitializedUrl = resolution.url;
      state.upstreamInstanceId = currentInstanceId || initReply?.result?.funplay?.context?.instance_id || '';

      await sendUpstream(resolution.url, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }).catch(() => {});
    }

    return { ok: true, resolution };
  }

  async function fetchUpstreamTools({ forceProbe = false } = {}) {
    const ready = await ensureUpstreamInitialized({ forceProbe });
    if (!ready.ok) {
      return { ok: false, tools: state.cachedUpstreamTools, source: 'cache', ready };
    }

    const listId = `cocos-mcp-tools-${state.nextInternalId++}`;
    const reply = await sendUpstream(ready.resolution.url, {
      jsonrpc: '2.0',
      id: listId,
      method: 'tools/list',
      params: {},
    });

    if (reply?.error || !Array.isArray(reply?.result?.tools)) {
      return { ok: false, tools: state.cachedUpstreamTools, source: 'cache', ready };
    }

    const upstreamTools = reply.result.tools.filter((tool) => !ROUTER_TOOL_NAMES.has(tool?.name));
    state.cachedUpstreamTools = upstreamTools;
    saveToolCache(cacheFile, upstreamTools, {
      projectPath: ready.resolution.projectPath,
      projectName: ready.resolution.projectName,
    });
    return { ok: true, tools: upstreamTools, source: 'live', ready };
  }

  function maybeNotifyToolsChanged(tools) {
    const signature = tools.map((t) => t.name).sort().join(',');
    if (state.lastToolNamesSignature && signature !== state.lastToolNamesSignature) {
      emitNotification({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      });
    }
    state.lastToolNamesSignature = signature;
  }

  async function forwardUpstreamRequest(message) {
    const attempt = async (forceProbe) => {
      const ready = await ensureUpstreamInitialized({ forceProbe });
      if (!ready.ok) {
        return { ready, reply: null };
      }
      const reply = await sendUpstream(ready.resolution.url, message);
      return { ready, reply };
    };

    try {
      const first = await attempt(false);
      if (!first.ready.ok) {
        return { ok: false, ready: first.ready };
      }
      return { ok: true, reply: first.reply, resolution: first.ready.resolution };
    } catch (firstError) {
      // Retry once after re-probing in case the editor restarted or switched ports.
      resetUpstreamSession();
      try {
        const second = await attempt(true);
        if (!second.ready.ok) {
          return { ok: false, ready: second.ready };
        }
        return { ok: true, reply: second.reply, resolution: second.ready.resolution };
      } catch (secondError) {
        return {
          ok: false,
          error: secondError.message || firstError.message,
        };
      }
    }
  }

  async function handleRouterToolCall(name, args = {}) {
    if (name === 'cocos_mcp_status') {
      const refresh = args.refresh !== false;
      const resolution = await resolveCurrentProject({ forceProbe: refresh });
      return makeToolResult({
        routerVersion: version,
        cwd,
        selectionSource: state.selectionSource,
        boundProjectPath: state.selectedProjectPath,
        online: Boolean(resolution?.online),
        projectName: resolution?.projectName || null,
        projectIdentity: resolution?.projectIdentity || null,
        url: resolution?.url || null,
        port: resolution?.port || null,
        isFallbackPort: Boolean(resolution?.isFallbackPort),
        context: resolution?.context || null,
        cachedUpstreamToolCount: state.cachedUpstreamTools.length,
        error: resolution && !resolution.online ? resolution.error : null,
      });
    }

    if (name === 'cocos_mcp_list_projects') {
      const extraPaths = [cwd];
      if (state.selectedProjectPath) extraPaths.push(state.selectedProjectPath);
      const projects = await discoverProjects({
        extraPaths,
        profilesDir,
        skipProcessLookup,
        skipDashboard,
        probeOfflineFallbacks: Boolean(args.probeOfflineFallbacks),
        timeoutMs: probeTimeoutMs,
      });
      const activeKey = state.selectedProjectPath ? normalizeProjectIdentityPath(state.selectedProjectPath) : null;
      return makeToolResult({
        cwd,
        activeProjectPath: state.selectedProjectPath,
        count: projects.length,
        onlineCount: projects.filter((item) => item.online).length,
        projects: projects.map((item) => ({
          name: item.name,
          projectPath: item.projectPath,
          version: item.version,
          online: item.online,
          running: item.running,
          port: item.port,
          isFallbackPort: item.isFallbackPort,
          url: item.url,
          projectIdentity: item.projectIdentity,
          isCurrent: Boolean(activeKey && normalizeProjectIdentityPath(item.projectPath) === activeKey),
          sources: item.sources,
        })),
      });
    }

    if (name === 'cocos_mcp_select_project') {
      const query = typeof args.project === 'string' ? args.project.trim() : '';
      if (!query) {
        return makeToolResult({ error: 'Argument "project" must be a non-empty project path or name.' }, { isError: true });
      }

      let targetPath = null;
      if (path.isAbsolute(query)) {
        targetPath = findCocosProjectRoot(query) || (isCocosProjectDir(query) ? path.resolve(query) : null);
        if (!targetPath) {
          return makeToolResult(
            { error: `Path is not a valid Cocos Creator project directory (missing assets/ or project files): ${query}` },
            { isError: true }
          );
        }
      } else {
        const discovered = await discoverProjects({
          extraPaths: [cwd],
          profilesDir,
          skipProcessLookup,
          skipDashboard,
          timeoutMs: probeTimeoutMs,
        });
        const lower = query.toLowerCase();
        const matches = discovered.filter(
          (item) =>
            item.name.toLowerCase() === lower
            || item.projectIdentity.toLowerCase() === lower
            || path.basename(item.projectPath).toLowerCase() === lower
        );
        if (matches.length === 0) {
          return makeToolResult(
            {
              error: `No discovered Cocos project matched "${query}". Pass an absolute project path or call cocos_mcp_list_projects first.`,
              availableProjects: discovered.map((item) => ({ name: item.name, projectPath: item.projectPath, online: item.online })),
            },
            { isError: true }
          );
        }
        if (matches.length > 1) {
          return makeToolResult(
            {
              error: `Multiple Cocos projects matched "${query}". Pass an explicit absolute path to disambiguate.`,
              matches: matches.map((item) => ({ name: item.name, projectPath: item.projectPath, online: item.online })),
            },
            { isError: true }
          );
        }
        targetPath = matches[0].projectPath;
      }

      const resolution = await resolveProjectEndpoint(targetPath, { timeoutMs: probeTimeoutMs });
      if (args.requireOnline && !resolution.online) {
        return makeToolResult(
          {
            error: resolution.error || 'Selected project Funplay MCP server is offline.',
            projectPath: targetPath,
            url: resolution.url,
          },
          { isError: true }
        );
      }

      state.selectedProjectPath = resolution.projectPath;
      state.selectionSource = 'tool';
      state.activeResolution = resolution;
      resetUpstreamSession();

      let refreshedToolCount = state.cachedUpstreamTools.length;
      if (resolution.online) {
        const fetched = await fetchUpstreamTools({ forceProbe: false });
        refreshedToolCount = fetched.tools.length;
        maybeNotifyToolsChanged([...ROUTER_TOOLS, ...fetched.tools]);
      }

      return makeToolResult({
        selected: true,
        projectPath: resolution.projectPath,
        projectName: resolution.projectName,
        projectIdentity: resolution.projectIdentity,
        online: resolution.online,
        url: resolution.url,
        port: resolution.port,
        isFallbackPort: resolution.isFallbackPort,
        context: resolution.context,
        upstreamToolCount: refreshedToolCount,
        warning: resolution.online ? null : resolution.error,
      });
    }

    return makeToolResult({ error: `Unknown router tool: ${name}` }, { isError: true });
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request.' },
      };
    }

    const id = getRequestId(message);
    const method = message.method;
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    if (isNotification(message)) {
      if (method === 'notifications/initialized' && state.activeResolution?.online) {
        await ensureUpstreamInitialized({ forceProbe: false }).catch(() => {});
      }
      return null;
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'initialize') {
      state.clientProtocolVersion = typeof params.protocolVersion === 'string' && params.protocolVersion
        ? params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      state.clientCapabilities = params.capabilities && typeof params.capabilities === 'object'
        ? params.capabilities
        : {};
      if (params.clientInfo && typeof params.clientInfo === 'object') {
        state.clientInfo = params.clientInfo;
      }

      let upstreamInit = null;
      try {
        const ready = await ensureUpstreamInitialized({ forceProbe: true });
        if (ready.ok) {
          upstreamInit = state.upstreamInitializeResult;
        }
      } catch {
        // Offline or unreachable at startup is allowed; router degrades gracefully.
      }

      const result = {
        protocolVersion: state.clientProtocolVersion,
        capabilities: {
          tools: { listChanged: true },
          resources: {},
          prompts: {},
        },
        serverInfo: {
          name: 'cocos-mcp',
          version,
        },
        instructions: 'Single-entrypoint Cocos MCP router forwarding to per-project Funplay Cocos MCP servers. Use cocos_mcp_status, cocos_mcp_list_projects, or cocos_mcp_select_project when switching or troubleshooting projects.',
        ...(upstreamInit?.funplay ? { funplay: upstreamInit.funplay } : {}),
      };
      return { jsonrpc: '2.0', id, result };
    }

    if (method === 'tools/list') {
      const fetched = await fetchUpstreamTools({ forceProbe: false }).catch(() => ({
        ok: false,
        tools: state.cachedUpstreamTools,
        source: 'cache',
      }));
      const merged = [...ROUTER_TOOLS, ...fetched.tools];
      state.lastToolNamesSignature = merged.map((t) => t.name).sort().join(',');
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: merged },
      };
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};

      if (ROUTER_TOOL_NAMES.has(toolName)) {
        const result = await handleRouterToolCall(toolName, toolArgs);
        return { jsonrpc: '2.0', id, result };
      }

      const forwarded = await forwardUpstreamRequest(message);
      if (!forwarded.ok) {
        const errMessage = forwarded.ready?.message || forwarded.error || 'Unable to reach Funplay Cocos MCP server.';
        return {
          jsonrpc: '2.0',
          id,
          result: makeToolResult(
            {
              error: errMessage,
              boundProjectPath: state.selectedProjectPath,
              hint: 'Use cocos_mcp_list_projects to inspect running Cocos Creator instances and cocos_mcp_select_project to bind one.',
            },
            { isError: true }
          ),
        };
      }

      if (!forwarded.reply) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'Empty response from upstream Funplay MCP server.' },
        };
      }
      return { ...forwarded.reply, id };
    }

    if (
      method === 'resources/list'
      || method === 'resources/read'
      || method === 'resources/templates/list'
      || method === 'prompts/list'
      || method === 'prompts/get'
    ) {
      const forwarded = await forwardUpstreamRequest(message);
      if (!forwarded.ok) {
        if (method === 'resources/list') {
          return { jsonrpc: '2.0', id, result: { resources: [] } };
        }
        if (method === 'resources/templates/list') {
          return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
        }
        if (method === 'prompts/list') {
          return { jsonrpc: '2.0', id, result: { prompts: [] } };
        }
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: forwarded.ready?.message || forwarded.error || 'Upstream Funplay MCP server is unavailable.',
          },
        };
      }
      return { ...forwarded.reply, id };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return {
    state,
    handleMessage,
    resolveCurrentProject,
  };
}

export async function readMessage(input) {
  const headers = new Map();

  while (true) {
    const line = await readHeaderLine(input);
    if (line === null) {
      if (headers.size === 0) {
        return { message: null, framing: 'ndjson' };
      }
      throw new Error('Unexpected EOF while reading MCP headers.');
    }

    const trimmed = line.trim();
    if (headers.size === 0 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
      return { message: trimmed, framing: 'ndjson' };
    }

    if (line === '') {
      break;
    }

    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    headers.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
  }

  const contentLength = Number.parseInt(headers.get('content-length') || '', 10);
  if (!Number.isFinite(contentLength) || contentLength < 0) {
    throw new Error('Missing Content-Length header.');
  }

  const payload = await readExact(input, contentLength);
  return { message: payload.toString('utf8'), framing: 'content-length' };
}

function readHeaderLine(input) {
  return new Promise((resolve, reject) => {
    const chunks = [];

    function cleanup() {
      input.off('readable', onReadable);
      input.off('end', onEnd);
      input.off('error', onError);
    }

    function onReadable() {
      let byte;
      while ((byte = input.read(1)) !== null) {
        if (byte[0] === 0x0a) {
          cleanup();
          if (chunks.length > 0 && chunks[chunks.length - 1][0] === 0x0d) {
            chunks.pop();
          }
          resolve(Buffer.concat(chunks).toString('utf8'));
          return;
        }
        chunks.push(byte);
      }
    }

    function onEnd() {
      cleanup();
      resolve(chunks.length === 0 ? null : Buffer.concat(chunks).toString('utf8'));
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    input.on('readable', onReadable);
    input.once('end', onEnd);
    input.once('error', onError);
    onReadable();
  });
}

function readExact(input, length) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let remaining = length;

    function cleanup() {
      input.off('readable', onReadable);
      input.off('end', onEnd);
      input.off('error', onError);
    }

    function onReadable() {
      while (remaining > 0) {
        const chunk = input.read(remaining);
        if (chunk === null) return;
        chunks.push(chunk);
        remaining -= chunk.length;
      }
      cleanup();
      resolve(Buffer.concat(chunks, length));
    }

    function onEnd() {
      cleanup();
      reject(new Error('Unexpected EOF while reading MCP payload.'));
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    input.on('readable', onReadable);
    input.once('end', onEnd);
    input.once('error', onError);
    onReadable();
  });
}

export function writeMessage(output, payloadObject, framing = 'ndjson') {
  const json = typeof payloadObject === 'string' ? payloadObject : JSON.stringify(payloadObject);
  const body = framing === 'ndjson' ? JSON.stringify(JSON.parse(json)) : json;
  const payload = Buffer.from(body, 'utf8');

  return new Promise((resolve, reject) => {
    if (framing === 'ndjson') {
      output.write(payload, (err) => {
        if (err) return reject(err);
        output.write('\n', (nlErr) => (nlErr ? reject(nlErr) : resolve()));
      });
      return;
    }

    output.write(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii', (headerErr) => {
      if (headerErr) return reject(headerErr);
      output.write(payload, (payloadErr) => (payloadErr ? reject(payloadErr) : resolve()));
    });
  });
}

export async function runStdioLoop({ input, output, routerOptions = {} }) {
  let activeFraming = 'ndjson';
  let writeChain = Promise.resolve();

  const enqueueWrite = (payload) => {
    writeChain = writeChain.then(() => writeMessage(output, payload, activeFraming));
    return writeChain;
  };

  const router = createCocosMcpRouter({
    ...routerOptions,
    onNotification: (notification) => {
      enqueueWrite(notification).catch((err) => {
        console.error(`[cocos-mcp] Failed to emit notification: ${err.message}`);
      });
    },
  });

  while (true) {
    const { message, framing } = await readMessage(input);
    if (message === null) {
      await writeChain;
      return;
    }
    if (framing) {
      activeFraming = framing;
    }

    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      await enqueueWrite({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      continue;
    }

    try {
      const response = await router.handleMessage(parsed);
      if (response !== null && response !== undefined) {
        await enqueueWrite(response);
      }
    } catch (error) {
      const id = getRequestId(parsed);
      if (id !== null) {
        await enqueueWrite({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: error.message || 'Internal router error' },
        });
      }
    }
  }
}

function getOption(args, name) {
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i].toLowerCase() === name.toLowerCase()) {
      return args[i + 1];
    }
  }
  return '';
}

function hasFlag(args, name) {
  return args.some((arg) => arg.toLowerCase() === name.toLowerCase());
}

function printHelp() {
  console.error('cocos-mcp');
  console.error('Single-entrypoint stdio MCP router for multiple Funplay Cocos Creator MCP instances.');
  console.error();
  console.error('Options:');
  console.error('  --project <path>            Bind an initial Cocos project path explicitly.');
  console.error('  --cache-file <path>         Path to the offline tool-list cache JSON file.');
  console.error('  --timeout-seconds <120>     Upstream HTTP timeout per request.');
  console.error('  --version                   Print version and exit.');
  console.error('  --help                      Show this help.');
  console.error();
  console.error('Environment:');
  console.error('  COCOS_MCP_PROJECT');
  console.error('  COCOS_MCP_TOOL_CACHE');
  console.error('  COCOS_MCP_TIMEOUT_SECONDS');
}

async function main() {
  const args = process.argv.slice(2);
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    printHelp();
    return 0;
  }
  if (hasFlag(args, '--version')) {
    console.error(`cocos-mcp ${readPackageVersion()}`);
    return 0;
  }

  const initialProject = getOption(args, '--project') || process.env.COCOS_MCP_PROJECT || '';
  const cacheFile = getOption(args, '--cache-file') || process.env.COCOS_MCP_TOOL_CACHE || DEFAULT_CACHE_FILE;
  const timeoutText = getOption(args, '--timeout-seconds') || process.env.COCOS_MCP_TIMEOUT_SECONDS || '120';
  const timeoutSeconds = Number.parseInt(timeoutText, 10);
  const timeoutMs = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds * 1000 : DEFAULT_TIMEOUT_MS;

  await runStdioLoop({
    input: process.stdin,
    output: process.stdout,
    routerOptions: {
      initialProject: initialProject || undefined,
      cacheFile,
      timeoutMs,
    },
  });
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isMainModule()) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(`[cocos-mcp] ${error.message}`);
    process.exitCode = 1;
  });
}
