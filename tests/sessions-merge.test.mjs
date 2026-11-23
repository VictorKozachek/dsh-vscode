import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeSessionSources, normalizeSessionId } from '../extension/src/sessions/merge.ts';

const acp = [
  { id: '1', workspaceId: 'ws', title: 'ACP', updatedAt: '2026-11-17T10:00:00Z', status: 'paused' }
];
const stored = [
  { id: '1', workspaceId: 'ws', title: 'История', updatedAt: '2026-11-17T09:00:00Z', status: 'paused', preset: 'cordis' },
  { id: '2', workspaceId: 'ws', title: 'Вторая', updatedAt: '2026-11-17T08:00:00Z', status: 'paused' }
];

test('mergeSessionSources: без дублей, активная помечена', () => {
  const merged = mergeSessionSources(acp, stored, '2');
  assert.equal(merged.length, 2);
  const second = merged.find((session) => session.id === '2');
  assert.equal(second.status, 'active');
  const first = merged.find((session) => session.id === '1');
  assert.equal(first.preset, 'cordis');
  assert.equal(normalizeSessionId('session-1'), '1');
});

test('mergeSessionSources: ACP-метаданные приоритетнее, пустые источники', () => {
  const merged = mergeSessionSources(
    [{ id: '1', workspaceId: 'ws', title: 'ACP', updatedAt: '2026-11-17T10:00:00Z' }],
    [{ id: '1', workspaceId: 'ws', title: 'Store', updatedAt: '2026-11-17T09:00:00Z', preset: 'cordis' }],
    null
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'ACP');
  assert.equal(merged[0].preset, 'cordis');
  assert.deepEqual(mergeSessionSources([], [], null), []);
});
