import assert from 'node:assert/strict';
import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import {
  SessionStore,
  encodeWorkspacePath,
  splitZstdFrames
} from '../extension/src/sessions/store.ts';

function zstdFrames(lines) {
  return Buffer.concat(lines.map((line) => zstdCompressSync(Buffer.from(`${line}\n`))));
}

const SESSION_LINES = [
  JSON.stringify({
    type: 'session',
    version: 4,
    id: 'session-20cf',
    createdAt: 1788184897592,
    cwd: '/repo/FirstOne',
    agentPreset: 'standard'
  }),
  JSON.stringify({ type: 'agent-preset/selected', seq: 3, time: 1788185169218, data: { agentPreset: 'cordis' } }),
  JSON.stringify({
    type: 'user/message',
    seq: 5,
    time: 1788185170782,
    data: { content: [{ type: 'text', text: 'Привет, сделай фичу' }], role: 'user' }
  }),
  JSON.stringify({
    type: 'assistant/message',
    seq: 6,
    time: 1788185171000,
    data: { content: [{ type: 'text', text: 'Готово' }] }
  })
];

test('encodeWorkspacePath: /a/b → --a-b--', () => {
  assert.equal(encodeWorkspacePath('/repo/FirstOne'), '--repo-FirstOne--');
});

test('splitZstdFrames: несколько кадров в одном JSONL-логе', () => {
  const frames = splitZstdFrames(zstdFrames(SESSION_LINES));
  assert.equal(frames.length, SESSION_LINES.length);
});

test('SessionStore: список сессий, заголовок/пресет/история', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-20cf');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  await writeFile(file, zstdFrames(SESSION_LINES));

  const store = new SessionStore({ root });
  const before = await stat(file);
  const result = await store.list(workspace);
  const after = await stat(file);
  assert.equal(result.sessions.length, 1);
  const session = result.sessions[0];
  assert.equal(session.summary.id, '20cf');
  assert.equal(session.summary.title, 'Привет, сделай фичу');
  assert.equal(session.summary.preset, 'cordis');
  assert.equal(session.messageCount, 2);
  assert.equal(after.mtimeMs, before.mtimeMs);

  const transcript = await store.transcript(workspace, '20cf');
  assert.deepEqual(transcript.messages.map((message) => message.role), ['user', 'assistant']);
  assert.equal(transcript.messages[0].text, 'Привет, сделай фичу');
});

test('SessionStore: битый/чужой лог не валит панель, warning', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-bad-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-bad');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.from('not zstd'));
  const store = new SessionStore({ root });
  const result = await store.list(workspace);
  assert.equal(result.sessions.length, 0);
  assert.equal(result.warnings.length, 1);

  const otherDir = path.join(root, encodeWorkspacePath(workspace), 'session-other');
  await mkdir(otherDir, { recursive: true });
  await writeFile(
    path.join(otherDir, 'session.v4.jsonl.zstd'),
    zstdFrames([
      JSON.stringify({ type: 'session', version: 4, id: 'session-other', cwd: '/other', createdAt: 1 }),
      JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: 'чужое' }] } })
    ])
  );
  const second = await store.list(workspace);
  assert.equal(second.sessions.length, 0);
});

test('session.lock помечает сессию занятой приложением', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-lock-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-locked');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  await writeFile(path.join(dir, 'session.lock'), '{}');
  const store = new SessionStore({ root, isLockLive: () => true });
  const result = await store.list(workspace);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].locked, true);
  assert.equal(result.sessions[0].summary.locked, true);
});

test('watch: debounce и отписка', async () => {
  let listener = null;
  const w = new SessionStore({
    root: '/tmp/unused',
    watch: (_root, notify) => {
      listener = notify;
      return () => {
        listener = null;
      };
    }
  });
  let calls = 0;
  const stop = w.watch(() => {
    calls += 1;
  }, 10);
  listener();
  assert.equal(calls, 0, 'debounce ещё не сработал');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(calls, 1);
  stop();
  assert.equal(listener, null, 'отписка снимает watcher');
});

test('SessionStore: title из session_projcache, fallback titleInput', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-cache-'));
  const cache = await mkdtemp(path.join(os.tmpdir(), 'dsh-title-cache-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-cached');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  await writeFile(
    path.join(cache, '20cf.json'),
    JSON.stringify({ record: { rows: { title: { val: 'Оркестратор' } } } })
  );
  const store = new SessionStore({ root, cacheRoot: cache });
  const result = await store.list(workspace);
  assert.equal(result.sessions[0].summary.title, 'Оркестратор');

  await writeFile(
    path.join(cache, '20cf.json'),
    JSON.stringify({
      record: { rows: { title: { val: '' }, titleInput: { val: { first: { text: 'Первое сообщение' } } } } }
    })
  );
  const second = new SessionStore({ root, cacheRoot: cache }).list(workspace);
  assert.equal((await second).sessions[0].summary.title, 'Первое сообщение');
});


test('#041: модель и пресет сессии из session_projcache', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-model-'));
  const cache = await mkdtemp(path.join(os.tmpdir(), 'dsh-model-cache-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-20cf');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  await writeFile(
    path.join(cache, '20cf.json'),
    JSON.stringify({
      record: {
        rows: {
          title: { val: 'Оркестратор' },
          modelSelection: {
            val: { lastUsed: { provider: 'deepseek-official', model: 'deepseek-flash' } }
          },
          agentPreset: { val: 'manager' }
        }
      }
    })
  );
  const result = await new SessionStore({ root, cacheRoot: cache }).list(workspace);
  assert.equal(result.sessions[0].summary.model, 'deepseek-flash');
  assert.equal(result.sessions[0].summary.preset, 'manager');
  assert.equal(result.sessions[0].summary.title, 'Оркестратор');

  // Без lastUsed модель не выдумывается.
  await writeFile(
    path.join(cache, '20cf.json'),
    JSON.stringify({ record: { rows: { modelSelection: { val: { lastUsed: null } } } } })
  );
  const second = await new SessionStore({ root, cacheRoot: cache }).list(workspace);
  assert.equal(second.sessions[0].summary.model, undefined);
});

test('session.lock: мёртвый держатель не блокирует, кэш обновляет locked', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-lock-live-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-live');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  let live = false;
  const store = new SessionStore({ root, isLockLive: () => live });
  assert.equal((await store.list(workspace)).sessions[0].locked, false);

  await writeFile(path.join(dir, 'session.lock'), '');
  assert.equal((await store.list(workspace)).sessions[0].locked, false, 'мёртвый lock не блокирует');
  live = true;
  const locked = await store.list(workspace);
  assert.equal(locked.sessions[0].locked, true);
  assert.equal(locked.sessions[0].summary.locked, true);
  live = false;
  const freed = await store.list(workspace);
  assert.equal(freed.sessions[0].locked, false, 'кэш отдаёт свежий locked');
  assert.equal(freed.sessions[0].summary.locked, undefined);
});

test('transcript находит каталог без префикса session-', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-noprefix-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), '588f82f1-b727-47ff-86fc-9a8ba67ad67b');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames([
    JSON.stringify({ type: 'session', version: 4, id: '588f82f1-b727-47ff-86fc-9a8ba67ad67b', cwd: workspace, createdAt: 1 }),
    JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: 'привет' }] } })
  ]));
  const store = new SessionStore({ root });
  const transcript = await store.transcript(workspace, '588f82f1-b727-47ff-86fc-9a8ba67ad67b');
  assert.equal(transcript?.messages[0].text, 'привет');
});

test('lockLiveByAge: Windows/без lsof — старый lock stale, свежий живой', async () => {
  const { lockLiveByAge } = await import('../extension/src/sessions/store.ts');
  const now = 1_800_000_000_000;
  assert.equal(lockLiveByAge(now - 1000, now), true);
  assert.equal(lockLiveByAge(now - 25 * 60 * 60 * 1000, now), false);
  assert.equal(lockLiveByAge(now - 2 * 24 * 60 * 60 * 1000, now, 3 * 24 * 60 * 60 * 1000), true);
});

test('isLockLive: stale только при lsof code=1, timeout/permission — live', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-lock-errors-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-err');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  await writeFile(path.join(dir, 'session.lock'), '');
  const store = new SessionStore({
    root,
    isLockLive: () => {
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    }
  });
  // Инжектированный порт, бросающий ошибку, не должен считаться stale.
  await assert.rejects(store.list(workspace), /timeout/);
});

test('старый lock не вызывает lsof (быстрый list)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-store-stale-fast-'));
  const workspace = '/repo/FirstOne';
  const dir = path.join(root, encodeWorkspacePath(workspace), 'session-old');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), zstdFrames(SESSION_LINES));
  const lock = path.join(dir, 'session.lock');
  await writeFile(lock, '');
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  await import('node:fs/promises').then((fs) => fs.utimes(lock, old, old));
  let calls = 0;
  const store = new SessionStore({
    root,
    isLockLive: () => {
      calls += 1;
      return true;
    }
  });
  const result = await store.list(workspace);
  assert.equal(result.sessions[0].locked, false);
  assert.equal(calls, 0, 'lsof не вызывается для старого lock');
});

test('watch с workspacePath ограничен каталогом воркспейса', async () => {
  let watched = null;
  const store = new SessionStore({
    root: '/sessions',
    watch: (directory, listener) => {
      watched = directory;
      return () => listener();
    }
  });
  store.watch(() => undefined, 10, '/repo/FirstOne');
  assert.equal(watched, path.join('/sessions', encodeWorkspacePath('/repo/FirstOne')));
});
