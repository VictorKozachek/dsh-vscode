import assert from 'node:assert/strict';
import test from 'node:test';

import { deliverToSession } from '../extension/src/kanban/delivery.ts';

function runtime({ failAt } = {}) {
  const calls = [];
  return {
    calls,
    async start() {
      calls.push('start');
      if (failAt === 'start') throw new Error('spawn failed');
    },
    async resumeSession(id) {
      calls.push(`resume:${id}`);
      if (failAt === 'resume') throw new Error('session locked');
    },
    async promptSession(id, text) {
      calls.push(`prompt:${id}:${text}`);
      if (failAt === 'prompt') throw new Error('prompt failed');
    },
    async stop() {
      calls.push('stop');
    }
  };
}

test('deliverToSession: start → resume → prompt → stop', async () => {
  const fake = runtime();
  const result = await deliverToSession(() => fake, 'session-1', 'наряд');
  assert.equal(result.ok, true);
  assert.deepEqual(fake.calls, ['start', 'resume:session-1', 'prompt:session-1:наряд', 'stop']);
});

test('deliverToSession: ошибка resume не маскирует stop и возвращает текст', async () => {
  const fake = runtime({ failAt: 'resume' });
  const result = await deliverToSession(() => fake, 'session-1', 'наряд');
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /session locked/);
  assert.deepEqual(fake.calls, ['start', 'resume:session-1', 'stop']);
});

test('deliverToSession: ошибка prompt всё равно останавливает рантайм', async () => {
  const fake = runtime({ failAt: 'prompt' });
  const result = await deliverToSession(() => fake, 'session-1', 'наряд');
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /prompt failed/);
  assert.equal(fake.calls.at(-1), 'stop');
});
