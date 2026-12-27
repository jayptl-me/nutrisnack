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
