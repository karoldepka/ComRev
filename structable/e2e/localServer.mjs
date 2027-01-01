// A server of the checks' own on this computer (E2E_BACKEND=local): the built backend on the tests' Postgres, and in
// front of it what Caddy and the sign-in service are to the real one: one address for REST, gRPC-Web and the public
// key that sign-in tokens are checked with. The key is made anew at every start, so the checks can be anyone
// (newDevice's `user`, harness.mjs) without an account anywhere, and nobody else can be.
// Its databases are emptied first, so the checks also find what goes wrong in a new installation. They are the tests'
// own on this computer (databases.test.toml), of which `cargo test` uses other parts: don't run both at once.
// Needs, in backend_rs/: cargo build; docker compose -f test_database/docker-compose.yml up -d --wait
import { spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGoogle } from './standInGoogle.mjs';

const BACKEND_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend_rs');
const PROGRAM = join(BACKEND_FOLDER, 'target', 'debug', process.platform === 'win32' ? 'backend_rs.exe' : 'backend_rs');
const DATABASES = join(BACKEND_FOLDER, 'databases.test.toml');
const FRONT_PORT = Number(process.env.E2E_LOCAL_PORT ?? 3910);
const REST_PORT = FRONT_PORT + 1;
const GRPC_PORT = FRONT_PORT + 2;
const GOOGLE_PORT = FRONT_PORT + 3;
const ADDRESS = `http://localhost:${FRONT_PORT}`;
const KEY_ID = 'browser-checks';
const READY_MS = 60_000;
const TOKEN_SECONDS = 6 * 3600;

// ── Sign-in tokens ────────────────────────────────────────────────────────────

const base64Url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** What the sign-in library keeps for someone signed in. `signingKey`: as startLocalServer gives it. */
export function sessionOf({ id, email }, signingKey) {
  const { key, issuer } = JSON.parse(signingKey);
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, aud: 'authenticated', role: 'authenticated', sub: id, email, iat: now, exp: now + TOKEN_SECONDS };
  const text = `${base64Url({ alg: 'ES256', typ: 'JWT', kid: KEY_ID })}.${base64Url(claims)}`;
  const signature = sign('sha256', Buffer.from(text), { key: createPrivateKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return {
    access_token: `${text}.${signature.toString('base64url')}`,
    refresh_token: 'none',
    token_type: 'bearer',
    expires_in: TOKEN_SECONDS,
    expires_at: claims.exp,
    user: { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
  };
}

// ── The server ────────────────────────────────────────────────────────────────

/** Passes a request on, and its answer back as it comes (Subscribe never ends). */
function passOn(request, response, port) {
  const onward = http.request({ host: '127.0.0.1', port, method: request.method, path: request.url, headers: request.headers }, (answer) => {
    response.writeHead(answer.statusCode, answer.headers);
    response.flushHeaders();
    answer.pipe(response);
  });
  onward.on('error', () => { if (response.headersSent) response.destroy(); else response.writeHead(502).end(); });
  response.on('close', () => onward.destroy());
  request.pipe(onward);
}

function openFront(publicKey) {
  const keys = JSON.stringify({ keys: [{ ...publicKey, kid: KEY_ID, alg: 'ES256', use: 'sig' }] });
  const front = http.createServer((request, response) => {
    if (request.url === '/auth/v1/.well-known/jwks.json') response.writeHead(200, { 'content-type': 'application/json' }).end(keys);
    else passOn(request, response, request.url.startsWith('/structable.Sync/') ? GRPC_PORT : REST_PORT);
  });
  return new Promise((resolve, reject) => front.once('error', reject).listen(FRONT_PORT, '127.0.0.1', () => resolve(front)));
}

function startProgram(options = [], more = {}) {
  if (!existsSync(PROGRAM)) throw new Error(`The server is not built. In backend_rs/: cargo build (${PROGRAM})`);
  const env = {
    ...process.env,
    DATABASES_TOML: DATABASES,
    // Never other databases than those: the program would look here, and in a .env of a folder above, without the list.
    DB_URLS: '',
    DATABASE_URL: '',
    DATABASES_SECRETS_TOML: join(BACKEND_FOLDER, 'no_secrets_needed.toml'),
    SUPABASE_URL: ADDRESS,
    LISTEN_ADDR: `127.0.0.1:${REST_PORT}`,
    GRPC_ADDR: `127.0.0.1:${GRPC_PORT}`,
    NO_COLOR: '1',
    ...more,
  };
  return spawn(PROGRAM, options, { env, cwd: BACKEND_FOLDER, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Whether every database of the list is on this computer: nothing else is ever emptied. */
function allOnThisComputer(list) {
  const databases = list.split('[[database]]').slice(1);
  return databases.length > 0 && databases.every((database) => /^host\s*=\s*"(127\.0\.0\.1|localhost)"\s*$/m.test(database));
}

/** Has the program do one thing and end; what it said. */
function runProgram(options) {
  const program = startProgram(options);
  let said = '';
  for (const stream of [program.stdout, program.stderr]) stream.on('data', (part) => { said += part; });
  return new Promise((resolve, reject) => program.once('close', (code) => {
    if (code === 0) resolve(said);
    else reject(new Error(`The server program failed (${options[0]}):\n${said.slice(-2000)}`));
  }));
}

async function emptyDatabases() {
  if (!allOnThisComputer(readFileSync(DATABASES, 'utf8'))) throw new Error(`Not emptied: ${DATABASES} names databases elsewhere`);
  await runProgram(['--NUKE__ALL_DB']);
}

/** Where the setup link leads, which makes who opens it the owner of what nobody owns. */
async function setupAddress() {
  const said = await runProgram(['--ownership-link', ADDRESS]);
  return new URL(said.match(/https?:\/\/\S+\/own#[0-9a-f]+/)[0]);
}

/** Until the program says it is ready and knows the key; its last lines when it doesn't. */
function untilReady(program) {
  return new Promise((resolve, reject) => {
    let said = '';
    const failed = (reason) => reject(new Error(`The local server ${reason}:\n${said.slice(-2000)}`));
    const deadline = setTimeout(() => failed(`was not ready within ${READY_MS / 1000} s`), READY_MS);
    const read = (part) => {
      said += part;
      if (process.env.E2E_SERVER_LOG) process.stdout.write(part);
      if (said.includes('ready in') && /loaded [1-9]\d* signing key/.test(said)) { clearTimeout(deadline); resolve(); }
    };
    program.stdout.on('data', read);
    program.stderr.on('data', read);
    program.once('exit', (code) => { clearTimeout(deadline); failed(`ended (${code})`); });
  });
}

/** Starts it: { address, signingKey, setupPath, googleAddress, stop }. */
export async function startLocalServer() {
  const startedAt = performance.now();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  // First of all: its port is taken while another run is going, whose databases these are.
  const front = await openFront(publicKey.export({ format: 'jwk' }));
  let program = null;
  let setup = null;
  let google = null;
  const stop = () => { program?.kill(); google?.stop(); front.closeAllConnections(); front.close(); };
  try {
    await emptyDatabases();
    setup = await setupAddress();
    google = await startGoogle(GOOGLE_PORT);
    program = startProgram([], google.env);
    await untilReady(program);
  } catch (error) {
    stop();
    throw error;
  }
  console.log(`(the local server is ready on ${ADDRESS} after ${Math.round(performance.now() - startedAt)} ms)`);
  const signingKey = JSON.stringify({ key: privateKey.export({ format: 'jwk' }), issuer: `${ADDRESS}/auth/v1` });
  return { address: ADDRESS, signingKey, setupPath: setup.pathname + setup.hash, googleAddress: google.address, stop };
}
