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
