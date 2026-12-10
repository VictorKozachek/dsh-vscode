import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

register('./helpers/ts-loader.mjs', import.meta.url);
const { SessionStore, encodeWorkspacePath } = await import('../extension/src/sessions/store.ts');
const { buildSessionsGroupDto } = await import('../extension/src/views/sessionsPanelData.ts');

const WORKSPACE = '/repo/dsh-rust';

function frames(lines) {
  return Buffer.concat(lines.map((line) => zstdCompressSync(Buffer.from(`${line}\n`))));
}

async function fixtureStore(sessionId, title) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-panel-store-'));
  const dir = path.join(root, encodeWorkspacePath(WORKSPACE), `session-${sessionId}`);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'session.v4.jsonl.zstd'),
    frames([
      JSON.stringify({
        type: 'session',
        version: 4,
        id: `session-${sessionId}`,
        cwd: WORKSPACE,
        createdAt: 1788184897592
      }),
      JSON.stringify({
        type: 'user/message',
        data: { content: [{ type: 'text', text: title }], role: 'user' }
      })
    ])
  );
  return { root };
}

test('#026: DTO сливает ACP и хранилище, хранилище дополняет title', async () => {
  const { root } = await fixtureStore('900', 'Сохранённая из приложения');
  try {
    const store = new SessionStore({ root });
    const stored = await store.list(WORKSPACE);
    assert.equal(stored.sessions.length, 1);

    const group = buildSessionsGroupDto({
      workspaceName: 'dsh-rust',
      acpSessions: [
        {
          id: 'session-900',
          workspaceId: 'ws',
          title: 'ACP-заголовок',
          updatedAt: '2026-11-17T10:00:00Z'
        },
        {
          id: 'session-901',
          workspaceId: 'ws',
          title: 'Только ACP',
          updatedAt: '2026-11-17T11:00:00Z'
        }
      ],
      storedSessions: stored.sessions.map((session) => session.summary),
      activeId: 'session-900'
    });

    assert.equal(group.sessions.length, 2, 'без дублей; сохранённая уже есть в ACP');
    const merged = group.sessions.find((session) => session.id === '900');
    assert.equal(merged.title, 'ACP-заголовок', 'ACP-заголовок приоритетнее');
    assert.equal(merged.active, true);
    assert.deepEqual(merged.actions, ['rename', 'stop']);
    assert.equal(group.activeId, '900', 'id нормализован, чтобы совпадать со строкой');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#026: сессия только из хранилища (#025) попадает в панель', async () => {
  const { root } = await fixtureStore('902', 'История приложения DSH');
  try {
    const stored = await new SessionStore({ root }).list(WORKSPACE);
    const group = buildSessionsGroupDto({
      workspaceName: 'dsh-rust',
      acpSessions: [],
      storedSessions: stored.sessions.map((session) => session.summary),
      activeId: null
    });
    assert.equal(group.sessions.length, 1);
    assert.equal(group.sessions[0].id, '902');
    assert.equal(group.sessions[0].title, 'История приложения DSH');
    assert.equal(group.sessions[0].active, false);
    assert.deepEqual(group.sessions[0].actions, ['rename']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#026: ошибка ACP не скрывает сохранённые сессии и видна как предупреждение', () => {
  const group = buildSessionsGroupDto({
    workspaceName: 'dsh-rust',
    acpSessions: [],
    storedSessions: [
      { id: 'store-1', workspaceId: 'ws', title: 'Store', updatedAt: '2026-11-17T10:00:00Z' }
    ],
    activeId: null,
    error: 'ACP недоступен'
  });
  assert.equal(group.sessions.length, 1);
  assert.match(group.error ?? '', /ACP недоступен — показаны сохранённые сессии/);

  const empty = buildSessionsGroupDto({
    workspaceName: 'dsh-rust',
    sessions: [],
    acpSessions: [],
    storedSessions: [],
    activeId: null,
    error: 'нет воркспейса'
  });
  assert.equal(empty.sessions.length, 0);
  assert.equal(empty.error, 'нет воркспейса');
});
