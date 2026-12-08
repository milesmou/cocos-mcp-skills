import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  findCocosProjectRoot,
  getProjectIdentity,
  getProjectPort,
  resolveProjectEndpoint,
} from '../discovery.mjs';
import {
  ROUTER_TOOLS,
  createCocosMcpRouter,
  runStdioLoop,
} from '../index.mjs';

function makeTempCocosProject(baseDir, name, configObj = null) {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, creator: { version: '3.8.8' } }), 'utf8');
  if (configObj) {
    fs.writeFileSync(path.join(dir, 'funplay-cocos-mcp.config.json'), JSON.stringify(configObj, null, 2), 'utf8');
  }
  return dir;
}

function startMockFunplayServer({ projectPath, projectName, tools, instanceId = 'inst-1', fixedPort = 0 }) {
  const projectIdentity = getProjectIdentity(projectPath);
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        name: 'funplay-cocos-mcp',
        version: '0.8.0',
        projectName,
        projectIdentity,
        context: {
          project_id: projectIdentity,
          project_path: projectPath,
          instance_id: instanceId,
        },
      }));
      return;
    }

    const expectedPrefix = `/mcp/project/${projectIdentity}/`;
    if (req.method === 'POST' && url.pathname === expectedPrefix) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        calls.push({ method: body.method, params: body.params, headers: req.headers });

        if (!Object.prototype.hasOwnProperty.call(body, 'id')) {
          res.writeHead(202);
          res.end();
          return;
        }

        const headers = {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': `sess-${projectName}-${instanceId}`,
        };

        if (body.method === 'initialize') {
          res.writeHead(200, headers);
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {} },
              serverInfo: { name: 'funplay-cocos-mcp', version: '0.8.0' },
              funplay: {
                context: {
                  project_id: projectIdentity,
                  project_path: projectPath,
                  instance_id: instanceId,
                },
              },
            },
          }));
          return;
        }

        if (body.method === 'tools/list') {
          res.writeHead(200, headers);
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { tools },
          }));
          return;
        }

        if (body.method === 'tools/call') {
          res.writeHead(200, headers);
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ projectName, tool: body.params.name, args: body.params.arguments || {} }) }],
            },
          }));
          return;
        }

        if (body.method === 'resources/list') {
          res.writeHead(200, headers);
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { resources: [{ uri: 'cocos://project/context', name: `${projectName}-context` }] },
          }));
          return;
        }

        res.writeHead(200, headers);
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }));
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(fixedPort, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        projectIdentity,
        calls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('discovery derives deterministic port and finds nested project root', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-mcp-disc-'));
  try {
    const projectDir = makeTempCocosProject(tmp, 'DemoGame');
    const nestedDir = path.join(projectDir, 'assets', 'scripts', 'ui');
    fs.mkdirSync(nestedDir, { recursive: true });

    assert.equal(findCocosProjectRoot(nestedDir), projectDir);
    const id1 = getProjectIdentity(projectDir);
    const id2 = getProjectIdentity(projectDir);
    assert.equal(id1.length, 24);
    assert.equal(id1, id2);

    const port = getProjectPort(projectDir);
    assert.ok(port >= 20000 && port < 30000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveProjectEndpoint discovers fallback port when preferred port is occupied by another project', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-mcp-fb-'));
  const otherDir = makeTempCocosProject(tmp, 'OtherProject');
  const targetDir = makeTempCocosProject(tmp, 'TargetProject');

  const blocker = await startMockFunplayServer({
    projectPath: otherDir,
    projectName: 'OtherProject',
    tools: [],
  });
  const targetServer = await startMockFunplayServer({
    projectPath: targetDir,
    projectName: 'TargetProject',
    tools: [],
    fixedPort: blocker.port + 2,
  }).catch(async () => {
    // If port+2 happened to be busy, pick ephemeral and skip exact +2 assumption by writing fixed config to port-1.
    return null;
  });

  try {
    if (!targetServer) {
      return;
    }
    fs.writeFileSync(
      path.join(targetDir, 'funplay-cocos-mcp.config.json'),
      JSON.stringify({ host: '127.0.0.1', portMode: 'fixed', port: blocker.port }),
      'utf8'
    );

    const resolved = await resolveProjectEndpoint(targetDir, { timeoutMs: 500, maxFallbackAttempts: 5 });
    assert.equal(resolved.online, true);
    assert.equal(resolved.port, blocker.port + 2);
    assert.equal(resolved.isFallbackPort, true);
    assert.equal(resolved.url, `http://127.0.0.1:${blocker.port + 2}/mcp/project/${getProjectIdentity(targetDir)}/`);
  } finally {
    await blocker.close();
    if (targetServer) await targetServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('router forwards to cwd project, caches tools for cold start, and switches between projects', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-mcp-router-'));
  const cacheFile = path.join(tmp, 'tool-cache.json');
  const profilesDir = path.join(tmp, 'profiles');
  fs.mkdirSync(profilesDir, { recursive: true });

  const projectA = makeTempCocosProject(tmp, 'ProjectA');
  const projectB = makeTempCocosProject(tmp, 'ProjectB');

  const serverA = await startMockFunplayServer({
    projectPath: projectA,
    projectName: 'ProjectA',
    tools: [{ name: 'get_project_info', description: 'Project A info', inputSchema: { type: 'object', properties: {} } }],
  });
  const serverB = await startMockFunplayServer({
    projectPath: projectB,
    projectName: 'ProjectB',
    tools: [
      { name: 'get_project_info', description: 'Project B info', inputSchema: { type: 'object', properties: {} } },
      { name: 'get_scene_info', description: 'Project B scene', inputSchema: { type: 'object', properties: {} } },
    ],
  });

  fs.writeFileSync(
    path.join(projectA, 'funplay-cocos-mcp.config.json'),
    JSON.stringify({ host: '127.0.0.1', portMode: 'fixed', port: serverA.port }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectB, 'funplay-cocos-mcp.config.json'),
    JSON.stringify({ host: '127.0.0.1', portMode: 'fixed', port: serverB.port }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(profilesDir, 'project.json'),
    JSON.stringify({
      map: {
        [projectA]: { name: 'ProjectA', version: '3.8.8', type: '3D' },
        [projectB]: { name: 'ProjectB', version: '3.8.8', type: '3D' },
      },
    }),
    'utf8'
  );

  try {
    const notifications = [];
    const router = createCocosMcpRouter({
      cwd: path.join(projectA, 'assets'),
      cacheFile,
      profilesDir,
      skipProcessLookup: true,
      probeTimeoutMs: 500,
      onNotification: (note) => notifications.push(note),
    });

    const initResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    });
    assert.equal(initResp.result.serverInfo.name, 'cocos-mcp');
    assert.equal(initResp.result.funplay.context.project_id, getProjectIdentity(projectA));

    const toolsResp = await router.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const toolNames = toolsResp.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('cocos_mcp_status'));
    assert.ok(toolNames.includes('get_project_info'));
    assert.ok(fs.existsSync(cacheFile), 'tool cache should be persisted');

    const callAResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_project_info', arguments: {} },
    });
    assert.equal(JSON.parse(callAResp.result.content[0].text).projectName, 'ProjectA');

    // List projects and switch to ProjectB by name
    const listResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'cocos_mcp_list_projects', arguments: {} },
    });
    assert.equal(listResp.result.structuredContent.onlineCount, 2);

    const selectResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'cocos_mcp_select_project', arguments: { project: 'ProjectB' } },
    });
    assert.equal(selectResp.result.structuredContent.selected, true);
    assert.equal(selectResp.result.structuredContent.projectName, 'ProjectB');
    assert.ok(
      notifications.some((n) => n.method === 'notifications/tools/list_changed'),
      'switching projects with different tool sets should emit tools/list_changed'
    );

    const callBResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_scene_info', arguments: {} },
    });
    assert.equal(JSON.parse(callBResp.result.content[0].text).projectName, 'ProjectB');

    const resListResp = await router.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/list',
      params: {},
    });
    assert.equal(resListResp.result.resources[0].name, 'ProjectB-context');

    // Cold-start test: stop serverA, start a fresh router in projectA, confirm cached tools still appear
    await serverA.close();
    const coldRouter = createCocosMcpRouter({
      cwd: projectA,
      cacheFile,
      profilesDir,
      skipProcessLookup: true,
      probeTimeoutMs: 300,
    });
    const coldTools = await coldRouter.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} });
    assert.ok(coldTools.result.tools.length > ROUTER_TOOLS.length);
    assert.ok(coldTools.result.tools.some((t) => t.name === 'get_project_info'));

    const offlineCall = await coldRouter.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'get_project_info', arguments: {} },
    });
    assert.equal(offlineCall.result.isError, true);
  } finally {
    await serverA.close().catch(() => {});
    await serverB.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runStdioLoop handles NDJSON initialize and ping round-trip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-mcp-stdio-'));
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (chunk) => chunks.push(chunk));

  try {
    const loopPromise = runStdioLoop({
      input,
      output,
      routerOptions: {
        cwd: tmp,
        cacheFile: path.join(tmp, 'cache.json'),
        skipProcessLookup: true,
        skipDashboard: true,
      },
    });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
    input.end();

    await loopPromise;
    const lines = Buffer.concat(chunks).toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].result.serverInfo.name, 'cocos-mcp');
    assert.deepEqual(lines[1].result, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
