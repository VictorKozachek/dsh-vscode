import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

register('./helpers/ts-loader.mjs', import.meta.url);
const { LiveSessionLog, writeDecision } = await import('../extension/src/sync/liveLog.ts');
const { SessionStore, encodeWorkspacePath } = await import('../extension/src/sessions/store.ts');

function frame(line) {
  return zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`));
}

function user(text) {
  return frame({ type: 'user/message', data: { content: [{ type: 'text', text }] } });
}

function assistant(text) {
  return frame({ type: 'assistant/message', data: { content: [{ type: 'text', text }] } });
}

test('#034: live-зеркало отдаёт только дописанные сообщения', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-'));
  const file = path.join(root, 'session.v4.jsonl.zstd');
  try {
    await writeFile(file, Buffer.concat([frame({ type: 'session', id: 'session-1', cwd: root }), user('старое')]));
    const log = new LiveSessionLog({
      filePath: file,
      sessionId: '1',
      readFile: (filePath) => readFile(filePath),
      stat: async () => ({ size: (await readFile(file)).length })
    });
    await log.start();
    assert.deepEqual(await log.poll(), [], 'история не считается новой');

    await writeFile(file, Buffer.concat([await readFile(file), user('из приложения'), assistant('ответ')]), {
      flag: 'w'
    });
    const messages = await log.poll();
    assert.deepEqual(messages.map((message) => [message.role, message.text]), [
      ['user', 'из приложения'],
      ['assistant', 'ответ']
    ]);
    assert.deepEqual(await log.poll(), [], 'повторно не отдаёт');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#034: неполный кадр не теряется и дочитывается следующим poll', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-partial-'));
  const file = path.join(root, 'session.v4.jsonl.zstd');
  try {
    await writeFile(file, Buffer.alloc(0));
    const log = new LiveSessionLog({
      filePath: file,
      sessionId: '1',
      readFile: (filePath) => readFile(filePath),
      stat: async () => ({ size: (await readFile(file)).length })
    });
    await log.start();
    const complete = user('целое');
    await writeFile(file, complete.subarray(0, complete.length - 2));
    assert.deepEqual(await log.poll(), [], 'неполный кадр ждёт');
    await writeFile(file, complete);
    const messages = await log.poll();
    assert.deepEqual(messages.map((message) => message.text), ['целое']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#034: занятая сессия — запись запрещена с понятным сообщением', () => {
  const locked = writeDecision(true);
  assert.equal(locked.canWrite, false);
  assert.match(locked.message ?? '', /занята приложением DSH/);
  assert.match(locked.message ?? '', /read-only/);
  assert.deepEqual(writeDecision(false), { canWrite: true, message: null });
});


test('#034: SessionStore.sessionFile + LiveSessionLog — tail из настоящего хранилища', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-store-'));
  const workspace = path.join(root, 'ws');
  const sessionDir = path.join(root, encodeWorkspacePath(workspace), 'session-777');
  try {
    await import('node:fs/promises').then((fs) => fs.mkdir(sessionDir, { recursive: true }));
    const file = path.join(sessionDir, 'session.v4.jsonl.zstd');
    await writeFile(
      file,
      Buffer.concat([
        frame({ type: 'session', id: 'session-777', cwd: workspace }),
        user('начало')
      ])
    );
    const store = new SessionStore({ root });
    assert.equal(await store.sessionFile(workspace, '777'), file);
    const mirror = new LiveSessionLog({
      filePath: file,
      sessionId: '777',
      readFile: (filePath) => readFile(filePath),
      stat: async (filePath) => ({ size: (await readFile(filePath)).length })
    });
    await mirror.start();
    await writeFile(file, Buffer.concat([await readFile(file), user('из DSH')]), { flag: 'w' });
    assert.deepEqual((await mirror.poll()).map((message) => message.text), ['из DSH']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
