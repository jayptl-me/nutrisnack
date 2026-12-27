import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_TOKEN = randomBytes(16).toString('hex');
const SMALL_CALORIE_BODY = { base64Image: 'aGVsbG8=', mimeType: 'image/png' };
const SMALL_CHAT_BODY = { history: [], message: 'What is a healthy snack?' };

async function getFreePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  probe.close();
  await once(probe, 'close');
  return port;
}

async function startServer(overrides = {}) {
  const port = overrides.PORT ? Number(overrides.PORT) : await getFreePort();
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PORT: String(port),
    ...overrides,
  };
  const child = spawn('bun', ['src/server/index.ts'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server did not start in time: ${stdout}\n${stderr}`));
    }, 60000);
    const check = () => {
      if (new RegExp(`Server is running on port ${port}\\b`).test(stdout)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', check);
    child.on('exit', (code) => {
      if (!new RegExp(`Server is running on port ${port}\\b`).test(stdout)) {
        clearTimeout(timer);
        reject(new Error(`server exited ${code}: ${stdout}\n${stderr}`));
      }
    });
  });

  const readyDeadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      await response.text();
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // server is still binding
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!ready) {
    child.kill();
    throw new Error(`server did not accept connections: ${stdout}\n${stderr}`);
  }

  return {
    child,
    port,
    output: () => `${stdout}\n${stderr}`,
  };
}

async function stopServer(server) {
  if (server.child.exitCode === null) {
    server.child.kill();
    await once(server.child, 'exit');
  }
}

async function postJson(port, route, body, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, body: json };
}

async function postJsonWithTimeout(port, route, body, headers, timeoutMs) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { status: response.status, body: json };
  } catch (error) {
    return { status: 0, body: null, error: error instanceof Error ? error.name : String(error) };
  }
}

function sendUnfinishedChunkedUpload(port, route, headers, payloadBytes, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: route,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Transfer-Encoding': 'chunked',
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => finish({ status: res.statusCode, body: data, error: null }));
      res.on('error', (error) => finish({ status: 0, body: '', error: error.code || error.message }));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish({ status: 0, body: '', error: 'no response before upload finished' });
    }, timeoutMs);
    req.on('error', (error) => finish({ status: 0, body: '', error: error.code || error.message }));
    // Write more than the 64 KB chat limit, but deliberately never end the request.
    const prefix = Buffer.from('{"history":[],"message":"');
    req.write(prefix);
    req.write(Buffer.alloc(Math.max(0, payloadBytes - prefix.length), 'x'));
  });
}

test('Gemini routes are off by default and never claim demo sign-in works', async () => {
  const server = await startServer();
  try {
    const calorie = await postJson(server.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, {
      Authorization: `Bearer ${TEST_TOKEN}`,
    });
    const chat = await postJson(server.port, '/api/chat', SMALL_CHAT_BODY, {
      Authorization: 'Bearer demo-token',
    });
    assert.equal(calorie.status, 403);
    assert.match(calorie.body?.error || '', /disabled by default/i);
    assert.equal(chat.status, 403);
    assert.match(chat.body?.error || '', /disabled by default/i);
  } finally {
    await stopServer(server);
  }
});

test('enabled routes require a private server access token and reject demo token', async () => {
  const unconfigured = await startServer({ ENABLE_GEMINI_ROUTES: 'true' });
  try {
    const response = await postJson(unconfigured.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, {
      Authorization: `Bearer ${TEST_TOKEN}`,
    });
    assert.equal(response.status, 503);
    assert.match(response.body?.error || '', /not configured/i);
  } finally {
    await stopServer(unconfigured);
  }

  const configured = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
  });
  try {
    const noAuth = await postJson(configured.port, '/api/chat', SMALL_CHAT_BODY);
    const demoAuth = await postJson(configured.port, '/api/chat', SMALL_CHAT_BODY, {
      Authorization: 'Bearer demo-token',
    });
    const wrongAuth = await postJson(configured.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, {
      Authorization: `Bearer ${'wrong'.repeat(8)}`,
    });
    assert.equal(noAuth.status, 401);
    assert.equal(demoAuth.status, 401);
    assert.equal(wrongAuth.status, 401);
  } finally {
    await stopServer(configured);
  }
});

test('enabled routes return a plain error when GEMINI_API_KEY is missing', async () => {
  const server = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
  });
  try {
    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };
    const calorie = await postJson(server.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, headers);
    const chat = await postJson(server.port, '/api/chat', SMALL_CHAT_BODY, headers);
    assert.equal(calorie.status, 503);
    assert.equal(calorie.body?.error, 'Gemini API key is not configured.');
    assert.equal(chat.status, 503);
    assert.equal(chat.body?.error, 'Gemini API key is not configured.');
  } finally {
    await stopServer(server);
  }
});

test('oversized requests are rejected before any key check or Gemini call', async () => {
  const server = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
  });
  try {
    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };
    const largeCalorie = await postJson(server.port, '/api/calorie/analyze', {
      base64Image: 'a'.repeat(2 * 1024 * 1024 + 100),
      mimeType: 'image/png',
    }, headers);
    const largeChat = await postJson(server.port, '/api/chat', {
      history: [],
      message: 'x'.repeat(70 * 1024),
    }, headers);
    assert.equal(largeCalorie.status, 413);
    assert.equal(largeChat.status, 413);
  } finally {
    await stopServer(server);
  }
});

test('one client is limited to ten requests per window', async () => {
  const server = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
  });
  try {
    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };
    const statuses = [];
    for (let index = 0; index < 11; index += 1) {
      const response = await postJson(server.port, '/api/chat', SMALL_CHAT_BODY, headers);
      statuses.push(response.status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(503));
    assert.equal(statuses[10], 429);
  } finally {
    await stopServer(server);
  }
});

test('Gemini fetch helper aborts a slow local service', async () => {
  const slowServer = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{}');
    }, 800);
  });
  slowServer.listen(0, '127.0.0.1');
  await once(slowServer, 'listening');
  const port = slowServer.address().port;

  try {
    const script = `
      import { fetchGemini, GeminiTimeoutError } from './src/server/gemini.ts';
      try {
        await fetchGemini('http://127.0.0.1:${port}/slow', { method: 'POST' });
        console.log('NO_TIMEOUT');
        process.exit(2);
      } catch (error) {
        console.log(error instanceof GeminiTimeoutError ? 'TIMEOUT_OK' : 'WRONG_ERROR:' + (error && error.name));
      }
    `;
    const result = spawnSync('bun', ['-e', script], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GEMINI_REQUEST_TIMEOUT_MS: '100',
      },
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /TIMEOUT_OK/);
  } finally {
    slowServer.close();
  }
});

test('both routes use the timeout helper and size limits', () => {
  const calorie = readFileSync(path.join(repoRoot, 'src/server/routes/calorie.ts'), 'utf8');
  const chat = readFileSync(path.join(repoRoot, 'src/server/routes/chat.ts'), 'utf8');
  assert.equal(calorie.includes('fetchGemini('), true);
  assert.equal(chat.includes('fetchGemini('), true);
  assert.equal(calorie.includes('readLimitedJson('), true);
  assert.equal(chat.includes('readLimitedJson('), true);
});

test('slow or endless Gemini response bodies time out with plain 503 and upstream bodies are size-limited', async () => {
  let mode = 'slowBody';
  const mockServer = http.createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (mode === 'slowBody') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"candidates":[');
        const timer = setTimeout(() => {
          response.end('{"content":{"parts":[{"text":"late"}]}}]}');
        }, 1200);
        response.on('close', () => clearTimeout(timer));
        return;
      }
      if (mode === 'endlessBody') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"candidates":[');
        const timer = setInterval(() => {
          if (!response.destroyed) response.write(' ');
        }, 25);
        response.on('close', () => clearInterval(timer));
        return;
      }
      if (mode === 'oversizedBody') {
        const text = 'a'.repeat(1500 * 1024);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}');
    });
  });
  mockServer.listen(0, '127.0.0.1');
  await once(mockServer, 'listening');
  const mockPort = mockServer.address().port;
  const server = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
    GEMINI_API_KEY: 'test-key',
    GEMINI_API_BASE_URL: `http://127.0.0.1:${mockPort}`,
    GEMINI_REQUEST_TIMEOUT_MS: '200',
  });
  try {
    const headers = { Authorization: `Bearer ${TEST_TOKEN}` };

    const slowChat = await postJsonWithTimeout(server.port, '/api/chat', SMALL_CHAT_BODY, headers, 2500);
    const slowCalorie = await postJsonWithTimeout(server.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, headers, 2500);
    assert.equal(slowChat.status, 503);
    assert.match(slowChat.body?.error || '', /timed out/i);
    assert.equal(slowCalorie.status, 503);
    assert.match(slowCalorie.body?.error || '', /timed out/i);

    mode = 'endlessBody';
    const endlessChat = await postJsonWithTimeout(server.port, '/api/chat', SMALL_CHAT_BODY, headers, 2500);
    const endlessCalorie = await postJsonWithTimeout(server.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, headers, 2500);
    assert.equal(endlessChat.status, 503);
    assert.match(endlessChat.body?.error || '', /timed out/i);
    assert.equal(endlessCalorie.status, 503);
    assert.match(endlessCalorie.body?.error || '', /timed out/i);

    mode = 'oversizedBody';
    const oversizedChat = await postJsonWithTimeout(server.port, '/api/chat', SMALL_CHAT_BODY, headers, 2500);
    const oversizedCalorie = await postJsonWithTimeout(server.port, '/api/calorie/analyze', SMALL_CALORIE_BODY, headers, 2500);
    assert.equal(oversizedChat.status, 502);
    assert.match(oversizedChat.body?.error || '', /too large/i);
    assert.equal(oversizedCalorie.status, 502);
    assert.match(oversizedCalorie.body?.error || '', /too large/i);
  } finally {
    await stopServer(server);
    mockServer.close();
  }
});

test('chunked oversized uploads are rejected with 413 while still being read', async () => {
  const server = await startServer({
    ENABLE_GEMINI_ROUTES: 'true',
    GEMINI_ACCESS_TOKEN: TEST_TOKEN,
  });
  try {
    const response = await sendUnfinishedChunkedUpload(
      server.port,
      '/api/chat',
      { Authorization: `Bearer ${TEST_TOKEN}` },
      70 * 1024,
      2000
    );
    assert.equal(response.status, 413, `expected an early 413, got ${JSON.stringify(response)}`);
    assert.match(String(response.body), /too large/i);
  } finally {
    await stopServer(server);
  }
});

test('dashboard says AI features are off for the public site and never ships the token', () => {
  const dashboard = readFileSync(path.join(repoRoot, 'src/pages/dashboard.tsx'), 'utf8');
  const uploader = readFileSync(path.join(repoRoot, 'src/components/dashboard/image-uploader.tsx'), 'utf8');
  const chat = readFileSync(path.join(repoRoot, 'src/components/dashboard/dietician-chat.tsx'), 'utf8');
  assert.match(dashboard, /AI features are off for the public site/i);
  assert.equal(/FoodAnalysisFeature|DieticianChat/.test(dashboard), false);
  assert.equal(/GEMINI_ACCESS_TOKEN/.test(dashboard + uploader + chat), false);

  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  assert.match(readme, /Authorization: Bearer \$GEMINI_ACCESS_TOKEN/);
  assert.match(readme, /\/api\/chat/);
  assert.match(readme, /\/api\/calorie\/analyze/);
});
