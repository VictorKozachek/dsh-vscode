import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

// acpRuntime.ts импортирует соседние модули без расширения — подставляем .ts.
register('./helpers/ts-loader.mjs', import.meta.url);
const { AcpRuntime } = await import('../extension/src/runtime/acpRuntime.ts');

const FIXTURE = path.resolve('tests/fixtures/fake-acp-runtime.mjs');
const tmpRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-acp-runtime-')));
after(() => rm(tmpRoot, { recursive: true, force: true }));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeoutMs = 5000, label = 'условие' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await sleep(10);
  }
  throw new Error(`не дождались: ${label}`);
}

let counter = 0;
async function harness(env = {}, options = {}) {
  counter += 1;
  const workspace = await mkdtemp(path.join(tmpRoot, `ws-${String(counter)}-`));
  const lines = [];
  const runtime = new AcpRuntime({
    workspacePath: workspace,
    executablePath: FIXTURE,
    homeDirectory: path.join(tmpRoot, 'home'),
    env: { ...process.env, ...env },
    logger: (line) => lines.push(line),
    requestTimeoutMs: 5000,
    shutdownGraceMs: 2000,
    restartInitialDelayMs: 50,
    restartMaxDelayMs: 200,
    maxRestartAttempts: 3,
    discovery: { allowNpxFallback: false },
    ...options
  });
  return { runtime, workspace, lines };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('ACPruntime: старт, версия, session.list/create/resume, остановка', async () => {
  const { runtime } = await harness();

  await runtime.start();
  assert.equal(runtime.state, 'running');
  assert.equal(runtime.version.acp, '9.9.9');
  assert.match(runtime.diagnostics.message, /готов/);

  const list = await runtime.request('session.list', { workspaceId: 'ws-1' });
  assert.equal(list.sessions[0].id, 'sess-existing');
  assert.equal(list.sessions[0].workspaceId, 'ws-1');

  const created = await runtime.request('session.create', { workspaceId: 'ws-1' });
  assert.match(created.sessionId, /^sess-/);

  const resumed = await runtime.request('session.resume', { sessionId: 'sess-1' });
  assert.equal(resumed.session.id, 'sess-1');

  assert.deepEqual(await runtime.request('workspace.ping', {}), {
    pong: true,
    protocolVersion: '9.9.9'
  });

  const pid = runtime.processId;
  assert.equal(typeof pid, 'number');
  await runtime.stop();
  assert.equal(runtime.state, 'stopped');
  await waitFor(() => !isAlive(pid), { label: 'процесс завершён' });
});

test('ACPruntime: turn.start превращается в токены, tool-события и turn.done', async () => {
  const { runtime } = await harness();
  await runtime.start();

  const tokens = [];
  const calls = [];
  const results = [];
  const done = [];
  runtime.on('token', (payload) => tokens.push(payload.text));
  runtime.on('tool.call', (payload) => calls.push(payload));
  runtime.on('tool.result', (payload) => results.push(payload));
  runtime.on('turn.done', (payload) => done.push(payload));

  const started = await runtime.request('turn.start', { sessionId: 'sess-1', input: 'привет' });
  assert.equal(started.sessionId, 'sess-1');
  assert.match(started.turnId, /^turn-/);

  await waitFor(() => done.length === 1, { label: 'turn.done' });
  assert.equal(tokens.join(''), 'Привет, мир!');
  assert.equal(calls[0].name, 'read_file');
  assert.deepEqual(calls[0].arguments, { path: 'README.md' });
  assert.equal(results[0].ok, true);
  assert.equal(done[0].finishReason, 'stop');
  await runtime.stop();
});

test('ACPruntime: turn.cancel — notification session/cancel, ход закрывается как cancelled', async () => {
  const logFile = path.join(tmpRoot, 'methods.log');
  const { runtime } = await harness({ FAKE_ACP_HANG_PROMPT: '1', FAKE_ACP_LOG: logFile });
  await runtime.start();

  const done = [];
  runtime.on('turn.done', (payload) => done.push(payload));

  await runtime.request('turn.start', { sessionId: 'sess-1', input: 'долго' });
  const cancelled = await runtime.request('turn.cancel', { sessionId: 'sess-1', turnId: 'turn-1' });
  assert.deepEqual(cancelled, { cancelled: true });

  await waitFor(() => done.length === 1, { label: 'cancelled turn.done' });
  assert.equal(done[0].finishReason, 'cancelled');
  await waitFor(async () => {
    try {
      const content = await readFile(logFile, 'utf8');
      return content.includes('session/cancel');
    } catch {
      return false;
    }
  }, { label: 'session/cancel в логе' });
  await runtime.stop();
});

test('ACPruntime: падение процесса — перезапуск по backoff, запросы снова работают', async () => {
  const crashFile = path.join(tmpRoot, 'crash.marker');
  const { runtime } = await harness({ FAKE_ACP_CRASH_FILE: crashFile });
  await runtime.start();

  await assert.rejects(() => runtime.request('session.list', {}), /завершился|не готов/);
  await waitFor(() => runtime.state === 'running', { label: 'рестарт рантайма' });

  const list = await runtime.request('session.list', {});
  assert.equal(list.sessions[0].id, 'sess-existing');
  await runtime.stop();
});

test('ACPruntime: рантайма нет — failed с инструкцией, extension host жив', async () => {
  const lines = [];
  const runtime = new AcpRuntime({
    workspacePath: tmpRoot,
    executablePath: path.join(tmpRoot, 'missing-dsh'),
    homeDirectory: path.join(tmpRoot, 'home'),
    logger: (line) => lines.push(line),
    discovery: { allowNpxFallback: false }
  });

  await runtime.start();
  assert.equal(runtime.state, 'failed');
  assert.match(runtime.diagnostics.message, /не найден/i);
  assert.match(runtime.diagnostics.instructions, /npm i -g @deepseek-ai\/dsh/);
  await assert.rejects(() => runtime.request('session.list', {}), /не готов/);
  await runtime.stop();
  assert.equal(runtime.state, 'failed');
});

test('ACPruntime: логи не содержат токенов', async () => {
  const { runtime, lines } = await harness({ FAKE_ACP_LOG: '' });
  await runtime.start();
  await runtime.request('session.list', {});
  await runtime.stop();
  const text = lines.join('\n');
  assert.ok(!/token=[^&\s]+/.test(text), 'токен в логе');
  assert.ok(!/Bearer\s+[A-Za-z0-9.]+/.test(text), 'bearer в логе');
});

test('ACP permission: запрос агента обрабатывается, событие approval.request и ответ сanceled', async () => {
  const logFile = path.join(tmpRoot, 'permission.log');
  const { runtime } = await harness({ FAKE_ACP_PERMISSION: '1', FAKE_ACP_LOG: logFile });
  await runtime.start();

  const approvals = [];
  const done = [];
  runtime.on('approval.request', (payload) => approvals.push(payload));
  runtime.on('turn.done', (payload) => done.push(payload));

  await runtime.request('turn.start', { sessionId: 'sess-1', input: 'запиши файл' });
  await waitFor(() => done.length === 1, { label: 'turn.done после permission' });
  await waitFor(async () => {
    try {
      return (await readFile(logFile, 'utf8')).includes('response:900');
    } catch {
      return false;
    }
  }, { label: 'ответ на permission' });

  assert.equal(approvals[0].tool, 'write_file');
  assert.equal(approvals[0].sessionId, 'sess-1');
  const log = await readFile(logFile, 'utf8');
  assert.match(log, /response:900:.*cancelled/s);
  await runtime.stop();
});

test('stop гасит дерево процессов (npx/grandchild)', async () => {
  const pidFile = path.join(tmpRoot, 'grandchild.pid');
  const { runtime } = await harness({ FAKE_ACP_GRANDCHILD_PID_FILE: pidFile });
  await runtime.start();
  await waitFor(() => existsSync(pidFile), { label: 'pid внука' });
  const grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());
  assert.ok(Number.isFinite(grandchildPid));

  await runtime.stop();
  await waitFor(() => !isAlive(grandchildPid), { label: 'внук завершён' });
});

test('stop во время discovery отменяет запуск (нет orphan-процесса)', async () => {
  let resolveWhich;
  const runtime = new AcpRuntime({
    workspacePath: tmpRoot,
    executablePath: 'dsh',
    homeDirectory: path.join(tmpRoot, 'home'),
    logger: () => undefined,
    discovery: {
      allowNpxFallback: false,
      which: () =>
        new Promise((resolve) => {
          resolveWhich = resolve;
        })
    }
  });

  const starting = runtime.start();
  await new Promise((resolve) => setImmediate(resolve));
  await runtime.stop();
  resolveWhich(FIXTURE);
  await starting;

  assert.equal(runtime.state, 'stopped');
  assert.equal(runtime.processId, undefined);
});

test('backoff: падения после initialize доходят до failed с растущими задержками', async () => {
  const { runtime, lines } = await harness(
    { FAKE_ACP_CRASH_AFTER_INIT: '1' },
    {
      restartInitialDelayMs: 20,
      restartDelayFactor: 2,
      maxRestartAttempts: 2,
      restartStableMs: 10_000
    }
  );
  await runtime.start();
  await waitFor(() => runtime.state === 'failed', { label: 'failed после crash loop', timeoutMs: 5000 });

  const text = lines.join('\n');
  assert.match(text, /перезапуск через 20 мс \(попытка 1\/2\)/);
  assert.match(text, /перезапуск через 40 мс \(попытка 2\/2\)/);
  assert.match(text, /попытки перезапуска исчерпаны/);
});

test('initialize error: дерево процессов гасится (внук не остаётся сиротой)', async () => {
  const pidFile = path.join(tmpRoot, 'init-error-grandchild.pid');
  const { runtime } = await harness({
    FAKE_ACP_INIT_ERROR: '1',
    FAKE_ACP_GRANDCHILD_PID_FILE: pidFile
  });
  await runtime.start();
  assert.equal(runtime.state, 'failed');
  await waitFor(() => existsSync(pidFile), { label: 'pid внука' });
  const pid = Number((await readFile(pidFile, 'utf8')).trim());
  await waitFor(() => !isAlive(pid), { label: 'внук завершён после initialize error' });
});

test('stop во время initialize даёт stopped, а не failed', async () => {
  const { runtime } = await harness({ FAKE_ACP_INIT_DELAY: '400' });
  const starting = runtime.start();
  await sleep(80);
  await runtime.stop();
  await starting;
  assert.equal(runtime.state, 'stopped');
});

test('spawn env: каталог node добавлен в начало PATH, остальной PATH сохранён', async () => {
  const { buildSpawnEnvironment, isEnvNodeScript } = await import(
    '../extension/src/runtime/acpRuntime.ts'
  );
  const env = buildSpawnEnvironment({ PATH: '/usr/bin:/bin', HOME: '/tmp' }, '/opt/node/bin/node');
  const parts = (env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':');
  assert.equal(parts[0], '/opt/node/bin');
  assert.ok(parts.includes('/usr/bin'));
  assert.ok(parts.includes('/bin'));
  assert.equal(env.HOME, '/tmp');

  const { writeFile, chmod } = await import('node:fs/promises');
  const script = path.join(tmpRoot, `env-node-${String(Date.now())}`);
  await writeFile(script, '#!/usr/bin/env node\nconsole.log(1)\n');
  assert.equal(await isEnvNodeScript(script), true);
  await chmod(script, 0o755);

  const plain = path.join(tmpRoot, `plain-${String(Date.now())}`);
  await writeFile(plain, '#!/bin/sh\necho 1\n');
  assert.equal(await isEnvNodeScript(plain), false);
});

test('env -i PATH без node + env-node shebang: fallback через process.execPath поднимает ACP', async () => {
  const { readFile, writeFile, chmod } = await import('node:fs/promises');
  const fixture = await readFile(FIXTURE, 'utf8');
  const script = path.join(tmpRoot, `dsh-env-node-${String(Date.now())}`);
  await writeFile(script, fixture);
  await chmod(script, 0o755);

  const workspace = await mkdtemp(path.join(tmpRoot, 'ws-fallback-'));
  const lines = [];
  const runtime = new AcpRuntime({
    workspacePath: workspace,
    executablePath: script,
    homeDirectory: path.join(tmpRoot, 'home-fallback'),
    env: { PATH: '/usr/bin:/bin', HOME: path.join(tmpRoot, 'home-fallback') },
    logger: (line) => lines.push(line),
    requestTimeoutMs: 5000,
    shutdownGraceMs: 2000,
    discovery: { allowNpxFallback: false }
  });
  await runtime.start();
  assert.equal(runtime.state, 'running', lines.join('\n'));
  assert.match(lines.join('\n'), /fallback env node → process\.execPath/);
  assert.match(lines.join('\n'), /node .*PATH/);
  const list = await runtime.request('session.list', { workspaceId: 'ws' });
  assert.ok(Array.isArray(list.sessions));
  await runtime.stop();
});

test('Electron: spawn plan использует process.execPath + ELECTRON_RUN_AS_NODE=1', async () => {
  const { buildSpawnPlan } = await import('../extension/src/runtime/acpRuntime.ts');
  const plan = buildSpawnPlan({
    command: '/opt/homebrew/bin/dsh',
    args: ['--profile', 'acp'],
    baseEnv: { PATH: '/usr/bin:/bin' },
    execPath: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    electron: true,
    isScript: false,
    envNode: true
  });
  assert.equal(plan.executable, '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness');
  assert.deepEqual([...plan.args], ['/opt/homebrew/bin/dsh', '--profile', 'acp']);
  assert.equal(plan.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(plan.fallback, true);
  assert.equal(plan.env.PATH, '/usr/bin:/bin', 'каталог Electron не добавляется в PATH');
});

test('реальный Electron (ELECTRON_RUN_AS_NODE=1) запускает env-node dsh без node в PATH', async (t) => {
  const { existsSync } = await import('node:fs');
  const electron = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
  if (!existsSync(electron)) {
    t.skip('Electron-бинарник недоступен в окружении');
    return;
  }
  const { readFile, writeFile, chmod } = await import('node:fs/promises');
  const fixture = await readFile(FIXTURE, 'utf8');
  const script = path.join(tmpRoot, `dsh-electron-${String(Date.now())}`);
  await writeFile(script, fixture);
  await chmod(script, 0o755);

  const workspace = await mkdtemp(path.join(tmpRoot, 'ws-electron-'));
  const home = path.join(tmpRoot, 'home-electron');
  const lines = [];
  const runtime = new AcpRuntime({
    workspacePath: workspace,
    executablePath: script,
    homeDirectory: home,
    env: { PATH: '/usr/bin:/bin', HOME: home },
    processExecPath: electron,
    electronRuntime: true,
    logger: (line) => lines.push(line),
    requestTimeoutMs: 5000,
    shutdownGraceMs: 2000,
    discovery: { allowNpxFallback: false }
  });
  await runtime.start();
  assert.equal(runtime.state, 'running', lines.join('\n'));
  assert.match(lines.join('\n'), /Electron, ELECTRON_RUN_AS_NODE=1/);
  const list = await runtime.request('session.list', { workspaceId: 'ws' });
  assert.ok(Array.isArray(list.sessions));
  await runtime.stop();
});

test('promptSession: наряд в конкретную сессию через ACP session/prompt', async () => {
  const { runtime } = await harness();
  try {
    await runtime.start();
    assert.equal(runtime.state, 'running');
    const result = await runtime.promptSession('sess-1', 'Доска: карточка #7 ждёт ревью');
    assert.ok(result !== undefined);
  } finally {
    await runtime.dispose();
  }
});

test('resumeSession + promptSession: доставка в сохранённую сессию другого процесса', async () => {
  const { runtime } = await harness();
  try {
    await runtime.start();
    const resumed = await runtime.resumeSession('session-existing');
    assert.ok(resumed !== undefined);
    const result = await runtime.promptSession('session-existing', 'наряд из VS Code');
    assert.ok(result !== undefined);
  } finally {
    await runtime.dispose();
  }
});

test('initialize #039: настраиваемый таймаут ждёт медленный handshake и даёт прогресс', async () => {
  const progress = [];
  const { runtime, lines } = await harness(
    { FAKE_ACP_INIT_DELAY: '300' },
    {
      initializeTimeoutMs: 2000,
      onProgress: (item) => progress.push(item)
    }
  );
  try {
    await runtime.start();
    assert.equal(runtime.state, 'running', lines.join('\n'));
    assert.equal(runtime.diagnostics.initializeTimeoutMs, 2000);
    const phases = progress.map((item) => item.phase);
    assert.ok(phases.includes('discovery'), 'прогресс поиска');
    assert.ok(phases.includes('spawn'), 'прогресс запуска');
    assert.ok(phases.includes('initialize'), 'прогресс ожидания initialize');
    assert.ok(phases.includes('ready'), 'прогресс готовности');
    assert.ok(
      progress.some((item) => /initialize/.test(item.message)),
      'сообщение ожидания initialize'
    );
  } finally {
    await runtime.dispose();
  }
});

test('initialize #039: таймаут → один автоматический повтор, второй процесс отвечает', async () => {
  const slowOnce = path.join(tmpRoot, `slow-once-${String(Date.now())}.marker`);
  const { runtime, lines } = await harness(
    { FAKE_ACP_INIT_SLOW_ONCE_FILE: slowOnce, FAKE_ACP_INIT_SLOW_MS: '1500' },
    { initializeTimeoutMs: 500, shutdownGraceMs: 1000 }
  );
  try {
    await runtime.start();
    assert.equal(runtime.state, 'running', lines.join('\n'));
    assert.match(lines.join('\n'), /initialize не ответил за 500 мс .* — повторяем/s);
    assert.ok(existsSync(slowOnce), 'первая (медленная) попытка действительно была');
    await runtime.request('session.list', { workspaceId: 'ws-1' });
  } finally {
    await runtime.dispose();
  }
});

test('initialize #039: таймаут после повтора — failed с cwd/stderr, PATH в diagnostics, дерево процессов чисто', async () => {
  const pidFile = path.join(tmpRoot, `init-timeout-grandchild-${String(Date.now())}.pid`);
  const { runtime, lines } = await harness(
    {
      FAKE_ACP_INIT_DELAY: '60000',
      FAKE_ACP_INIT_STDERR: 'boot: загружаю большой DSH_HOME (sessions/memory)',
      FAKE_ACP_GRANDCHILD_PID_FILE: pidFile
    },
    { initializeTimeoutMs: 500, initializeRetries: 1, shutdownGraceMs: 1000 }
  );

  const readPid = async () => {
    try {
      const value = Number((await readFile(pidFile, 'utf8')).trim());
      return Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const pids = [];
  try {
    const starting = runtime.start();
    await waitFor(async () => pids.length === 0 && (await readPid()) !== undefined, {
      label: 'первый процесс запущен'
    });
    pids.push(await readPid());
    await waitFor(
      async () => {
        const pid = await readPid();
        return pid !== undefined && pid !== pids[0];
      },
      { label: 'второй процесс после повтора' }
    );
    pids.push(await readPid());
    await starting;

    assert.equal(runtime.state, 'failed');
    assert.equal(runtime.processId, undefined);
    const diagnostics = runtime.diagnostics;
    assert.match(diagnostics.message, /initialize не удался после повторной попытки/);
    assert.match(diagnostics.message, /initializeTimeoutMs=500/);
    assert.match(diagnostics.message, /cwd=/);
    assert.match(diagnostics.message, /boot: загружаю большой DSH_HOME/);
    assert.ok(diagnostics.envPath?.includes('/'), 'PATH процесса в diagnostics');
    assert.ok(
      diagnostics.stderrTail?.some((line) => line.includes('DSH_HOME')),
      'stderr попал в diagnostics'
    );
    assert.match(lines.join('\n'), /initialize не ответил за 500 мс \(попытка 1\/2\)/);
    for (const pid of pids) {
      await waitFor(() => !isAlive(pid), { label: `процесс ${String(pid)} завершён` });
    }
  } finally {
    await runtime.stop();
  }
});

test('initializeTimeoutMsFromConfig #039: дефолт 90 с, числа/строки, мусор → дефолт', async () => {
  const { initializeTimeoutMsFromConfig, DEFAULT_INITIALIZE_TIMEOUT_MS } = await import(
    '../extension/src/runtime/acpRuntime.ts'
  );
  assert.equal(DEFAULT_INITIALIZE_TIMEOUT_MS, 90_000);
  assert.equal(initializeTimeoutMsFromConfig(undefined), 90_000);
  assert.equal(initializeTimeoutMsFromConfig(150), 150);
  assert.equal(initializeTimeoutMsFromConfig('45000'), 45_000);
  assert.equal(initializeTimeoutMsFromConfig(0), 90_000);
  assert.equal(initializeTimeoutMsFromConfig(-5), 90_000);
  assert.equal(initializeTimeoutMsFromConfig('abc'), 90_000);
  assert.equal(initializeTimeoutMsFromConfig(Number.NaN), 90_000);
});

test('#039 review: SIGTERM проигнорирован → SIGKILL, повтор отвечает, старый процесс мёртв', async () => {
  const slowOnce = path.join(tmpRoot, `sigkill-slow-${String(Date.now())}.marker`);
  const pidFile = path.join(tmpRoot, `sigkill-grandchild-${String(Date.now())}.pid`);
  const { runtime, lines } = await harness(
    {
      FAKE_ACP_IGNORE_SIGTERM: '1',
      FAKE_ACP_INIT_SLOW_ONCE_FILE: slowOnce,
      FAKE_ACP_INIT_SLOW_MS: '1500',
      FAKE_ACP_GRANDCHILD_PID_FILE: pidFile
    },
    { initializeTimeoutMs: 300, initializeRetries: 1, shutdownGraceMs: 300 }
  );
  const readPid = async () => {
    try {
      const value = Number((await readFile(pidFile, 'utf8')).trim());
      return Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  let firstPid;
  let secondPid;
  try {
    const starting = runtime.start();
    await waitFor(async () => (await readPid()) !== undefined, {
      label: 'первый процесс запущен'
    });
    firstPid = await readPid();
    await waitFor(
      async () => {
        const pid = await readPid();
        return pid !== undefined && pid !== firstPid;
      },
      { label: 'второй процесс после SIGKILL' }
    );
    secondPid = await readPid();
    await starting;

    assert.equal(runtime.state, 'running', lines.join('\n'));
    assert.equal(runtime.diagnostics.initializeAttempts, 2);
    assert.equal(typeof runtime.processId, 'number');
    assert.match(lines.join('\n'), /initialize не ответил за 300 мс \(попытка 1\/2\)/);
    await waitFor(() => !isAlive(firstPid), { label: 'первый процесс убит' });
    assert.equal(isAlive(secondPid), true, 'второй процесс жив и управляем');
  } finally {
    await runtime.dispose();
  }
  if (secondPid !== undefined) {
    await waitFor(() => !isAlive(secondPid), { label: 'второй процесс остановлен' });
  }
});

test('#039 review: stop() во время повтора не спавнит процесс после остановки', async () => {
  const pidFile = path.join(tmpRoot, `stop-retry-grandchild-${String(Date.now())}.pid`);
  const { runtime, lines } = await harness(
    {
      FAKE_ACP_IGNORE_SIGTERM: '1',
      FAKE_ACP_INIT_DELAY: '60000',
      FAKE_ACP_GRANDCHILD_PID_FILE: pidFile
    },
    { initializeTimeoutMs: 150, initializeRetries: 2, shutdownGraceMs: 300 }
  );
  const readPid = async () => {
    try {
      const value = Number((await readFile(pidFile, 'utf8')).trim());
      return Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  let firstPid;
  try {
    const starting = runtime.start();
    await waitFor(async () => (await readPid()) !== undefined, {
      label: 'процесс запущен'
    });
    firstPid = await readPid();
    await waitFor(() => /повторяем после остановки процесса/.test(lines.join('\n')), {
      label: 'повтор начался'
    });
    await runtime.stop();
    await starting;

    assert.equal(runtime.state, 'stopped');
    assert.equal(runtime.processId, undefined);
    await waitFor(() => !isAlive(firstPid), { label: 'первый процесс остановлен' });
    assert.equal(await readPid(), firstPid, 'второй процесс не спавнился после stop()');
    await sleep(300);
    assert.equal(await readPid(), firstPid, 'спустя время нового процесса тоже нет');
  } finally {
    await runtime.dispose();
  }
});

test('#039 review: таймаут AcpPeer — типизированный признак, а не regexp по тексту', async () => {
  const { AcpPeer } = await import('../extension/src/runtime/acpPeer.ts');
  const { PassThrough } = await import('node:stream');
  const input = new PassThrough();
  const output = new PassThrough();
  const peer = new AcpPeer({
    input,
    output,
    requestTimeoutMs: 20,
    log: () => undefined,
    onNotification: () => undefined
  });
  try {
    await assert.rejects(
      () => peer.request('initialize', {}, { timeoutMs: 20 }),
      (error) => {
        assert.equal(error.timeout, true);
        assert.equal(error.method, 'initialize');
        return true;
      }
    );
  } finally {
    peer.dispose(new Error('done'));
  }
});

test('#041: session.create берёт модель из ACP configOptions и применяет выбор диалога', async () => {
  const logFile = path.join(tmpRoot, `models-${String(Date.now())}.log`);
  const { runtime } = await harness({
    FAKE_ACP_MODELS: 'deepseek-chat,deepseek-flash',
    FAKE_ACP_MODEL: 'deepseek-chat',
    FAKE_ACP_LOG: logFile
  });
  try {
    await runtime.start();
    // До create/resume список моделей неизвестен: ACP отдаёт его только с сессией.
    assert.deepEqual(runtime.availableModels, []);

    const created = await runtime.request('session.create', {
      workspaceId: 'ws-1',
      model: 'deepseek-flash'
    });
    assert.equal(runtime.sessionModel(created.sessionId), 'deepseek-flash');
    assert.deepEqual(runtime.availableModels, ['deepseek-chat', 'deepseek-flash']);
    const log = await readFile(logFile, 'utf8');
    assert.match(log, /session\/set_config_option/);

    const listed = await runtime.request('session.list', { workspaceId: 'ws-1' });
    const existing = listed.sessions.find((session) => session.id === 'sess-existing');
    assert.equal(existing.model, undefined, 'чужой сессии модель не выдумывается');
  } finally {
    await runtime.dispose();
  }
});

test('#041: session.resume отдаёт модель сессии из configOptions', async () => {
  const { runtime } = await harness({
    FAKE_ACP_MODELS: 'deepseek-chat,deepseek-v4-flash',
    FAKE_ACP_MODEL: 'deepseek-v4-flash'
  });
  try {
    await runtime.start();
    const resumed = await runtime.request('session.resume', { sessionId: 'sess-1' });
    assert.equal(resumed.session.model, 'deepseek-v4-flash');
    assert.equal(runtime.sessionModel('sess-1'), 'deepseek-v4-flash');
    assert.deepEqual(runtime.availableModels, ['deepseek-chat', 'deepseek-v4-flash']);
  } finally {
    await runtime.dispose();
  }
});

test('#041: неизвестная модель не отправляется в set_config_option, остаётся модель рантайма', async () => {
  const logFile = path.join(tmpRoot, `models-ghost-${String(Date.now())}.log`);
  const { runtime, lines } = await harness({
    FAKE_ACP_MODELS: 'deepseek-chat,deepseek-flash',
    FAKE_ACP_MODEL: 'deepseek-chat',
    FAKE_ACP_LOG: logFile
  });
  try {
    await runtime.start();
    const created = await runtime.request('session.create', {
      workspaceId: 'ws-1',
      model: 'ghost-model'
    });
    assert.equal(runtime.sessionModel(created.sessionId), 'deepseek-chat');
    const log = await readFile(logFile, 'utf8');
    assert.doesNotMatch(log, /session\/set_config_option/);
    assert.match(lines.join('\n'), /модель ghost-model не найдена в списке рантайма/);
  } finally {
    await runtime.dispose();
  }
});
