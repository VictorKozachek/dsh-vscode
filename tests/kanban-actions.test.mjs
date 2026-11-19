import assert from 'node:assert/strict';
import test from 'node:test';

import { actionsForStatus, runCardAction } from '../extension/src/kanban/actions.ts';

function harness({ confirm = true, result = { code: 0, stdout: 'ok', stderr: '' }, error } = {}) {
  const calls = [];
  const errors = [];
  const confirmed = [];
  return {
    calls,
    errors,
    confirmed,
    ports: {
      repoRoot: '/repo',
      async execScript(script, args) {
        calls.push([script, ...args]);
        if (error !== undefined) {
          throw error;
        }
        return result;
      },
      async confirm(message) {
        confirmed.push(message);
        return confirm;
      },
      showError(message) {
        errors.push(message);
      }
    }
  };
}

test('actionsForStatus: backlog/todo/ready', () => {
  assert.deepEqual(actionsForStatus('backlog'), ['promote']);
  assert.deepEqual(actionsForStatus('todo'), ['promote', 'backlog']);
  assert.deepEqual(actionsForStatus('ready'), ['merge']);
  assert.deepEqual(actionsForStatus('in-progress'), []);
});

test('promote: task-move.sh todo --owner, подтверждение', async () => {
  const h = harness();
  const result = await runCardAction(h.ports, {
    action: 'promote',
    cardId: '7',
    owner: 'session-1'
  });
  assert.equal(result.ok, true);
  assert.deepEqual(h.calls, [['bin/task-move.sh', '7', 'todo', '--owner', 'session-1']]);
  assert.equal(h.confirmed.length, 1);
});

test('backlog: без подтверждения; merge требует подтверждение', async () => {
  const h = harness();
  await runCardAction(h.ports, { action: 'backlog', cardId: '7' });
  assert.deepEqual(h.calls[0], ['bin/task-move.sh', '7', 'backlog']);
  assert.equal(h.confirmed.length, 0);

  const no = harness({ confirm: false });
  const result = await runCardAction(no.ports, { action: 'merge', cardId: '8' });
  assert.equal(result.ok, false);
  assert.equal(no.calls.length, 0, 'без подтверждения скрипт не запускается');
});

test('newTask и ошибки скриптов', async () => {
  const h = harness();
  await runCardAction(h.ports, { action: 'newTask', title: 'Новая задача' });
  assert.deepEqual(h.calls[0], ['bin/task-new.sh', 'Новая задача', '--backlog']);

  const failing = harness({ result: { code: 2, stdout: '', stderr: 'грязный worktree' } });
  const failed = await runCardAction(failing.ports, { action: 'merge', cardId: '9' });
  assert.equal(failed.ok, false);
  assert.match(failing.errors[0], /кодом 2.*грязный worktree/);

  const broken = harness({ error: new Error('нет git') });
  const errored = await runCardAction(broken.ports, { action: 'backlog', cardId: '1' });
  assert.equal(errored.ok, false);
  assert.match(broken.errors[0], /нет git/);
});
