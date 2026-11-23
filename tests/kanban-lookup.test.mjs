import assert from 'node:assert/strict';
import test from 'node:test';

import { selectCardFile } from '../extension/src/kanban/lookup.ts';

const ROOT = '/repo';

test('main-карточка с унаследованными копиями в чужих worktrees → main', () => {
  const files = [
    `${ROOT}/.kanban/tasks/040.md`,
    `${ROOT}/worktrees/025/.kanban/tasks/040.md`,
    `${ROOT}/worktrees/033/.kanban/tasks/040.md`,
    `${ROOT}/worktrees/037/.kanban/tasks/040.md`
  ];
  const selected = selectCardFile(files, [ROOT], '040');
  assert.deepEqual(selected, {
    filePath: `${ROOT}/.kanban/tasks/040.md`,
    cardRoot: ROOT,
    workspaceRoot: ROOT
  });
});

test('своя worktree-копия важнее main', () => {
  const files = [
    `${ROOT}/.kanban/tasks/007.md`,
    `${ROOT}/worktrees/007/.kanban/tasks/007.md`,
    `${ROOT}/worktrees/008/.kanban/tasks/007.md`
  ];
  const selected = selectCardFile(files, [ROOT], '007');
  assert.equal(selected?.filePath, `${ROOT}/worktrees/007/.kanban/tasks/007.md`);
  assert.equal(selected?.cardRoot, `${ROOT}/worktrees/007`);
  assert.equal(selected?.workspaceRoot, ROOT);
});

test('только main-копия — выбирается она', () => {
  const selected = selectCardFile([`${ROOT}/.kanban/tasks/007.md`], [ROOT], '007');
  assert.equal(selected?.cardRoot, ROOT);
});

test('одинаковый id в разных workspace-корнях — null', () => {
  const files = [`${ROOT}/.kanban/tasks/007.md`, `/repoB/.kanban/tasks/007.md`];
  assert.equal(selectCardFile(files, [ROOT, '/repoB'], '007'), null);
});

test('Windows-пути: C:\\repo + worktrees\\007', () => {
  const files = [
    'C:\\repo\\.kanban\\tasks\\007.md',
    'C:\\repo\\worktrees\\007\\.kanban\\tasks\\007.md'
  ];
  const selected = selectCardFile(files, ['C:\\repo'], '007');
  assert.ok(selected, 'Windows-путь найден');
  assert.match(selected.filePath.replace(/\\/g, '/'), /worktrees\/007\/\.kanban\/tasks\/007\.md$/);
  assert.equal(selected.workspaceRoot, 'C:\\repo');
});
