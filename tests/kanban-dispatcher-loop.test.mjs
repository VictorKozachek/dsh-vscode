import assert from 'node:assert/strict';
import test from 'node:test';

import { createDispatcherLoop } from '../extension/src/kanban/dispatcherLoop.ts';

test('refresh во время доставки запускает второй проход', async () => {
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const loop = createDispatcherLoop(async () => {
    runs += 1;
    if (runs === 1) {
      await gate;
    }
  });
  const first = loop.request();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(loop.running, true);
  await loop.request(); // пришёл во время доставки
  release();
  await first;
  assert.equal(runs, 2, 'второй проход после завершения');
  assert.equal(loop.running, false);
});

test('последовательные вызовы после завершения не дублируются', async () => {
  let runs = 0;
  const loop = createDispatcherLoop(async () => {
    runs += 1;
  });
  await loop.request();
  await loop.request();
  assert.equal(runs, 2);
});
