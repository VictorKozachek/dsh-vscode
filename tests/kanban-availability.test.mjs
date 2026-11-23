import assert from 'node:assert/strict';
import test from 'node:test';

import { isKanbanBoardAvailable } from '../extension/src/views/kanbanAvailability.ts';

test('Board доступна только при enabled и наличии .kanban/tasks', async () => {
  assert.equal(await isKanbanBoardAvailable({ enabled: true, tasksDirectoryExists: () => true }), true);
  assert.equal(await isKanbanBoardAvailable({ enabled: false, tasksDirectoryExists: () => true }), false);
  assert.equal(await isKanbanBoardAvailable({ enabled: true, tasksDirectoryExists: () => false }), false);
  assert.equal(
    await isKanbanBoardAvailable({
      enabled: true,
      tasksDirectoryExists: () => {
        throw new Error('EPERM');
      }
    }),
    false
  );
});
