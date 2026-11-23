import assert from 'node:assert/strict';
import test from 'node:test';

import { selectCardFile } from '../extension/src/kanban/lookup.ts';

const ROOT = '/repo';

test('main + worktree копии одной задачи — не multi-root, выбирается worktree', () => {
  const files = [
    `${ROOT}/.kanban/tasks/007.md`,
    `${ROOT}/worktrees/007/.kanban/tasks/007.md`
  ];
  const selected = selectCardFile(files, [ROOT]);
  assert.ok(selected);
  assert.equal(selected.filePath, `${ROOT}/worktrees/007/.kanban/tasks/007.md`);
  assert.equal(selected.cardRoot, `${ROOT}/worktrees/007`);
  assert.equal(selected.workspaceRoot, ROOT);
});

test('только main-копия — выбирается она', () => {
  const selected = selectCardFile([`${ROOT}/.kanban/tasks/007.md`], [ROOT]);
  assert.equal(selected?.cardRoot, ROOT);
});

test('одинаковый id в разных workspace-корнях — ошибка (null)', () => {
  const files = [
    `${ROOT}/.kanban/tasks/007.md`,
    `/repoB/.kanban/tasks/007.md`
  ];
  assert.equal(selectCardFile(files, [ROOT, '/repoB']), null);
});

test('вложенный worktree не считается отдельным workspace', () => {
  const files = [
    `${ROOT}/worktrees/007/.kanban/tasks/007.md`,
    `${ROOT}/worktrees/008/.kanban/tasks/007.md`
  ];
  const selected = selectCardFile(files, [ROOT]);
  assert.equal(selected?.workspaceRoot, ROOT);
  assert.match(selected?.filePath ?? '', /worktrees\/007/);
});
