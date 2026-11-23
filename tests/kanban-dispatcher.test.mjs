import assert from 'node:assert/strict';
import test from 'node:test';

import {
  deliveryKey,
  dispatchNotices,
  planNotices
} from '../extension/src/kanban/dispatcher.ts';

function card(id, status, extra = {}) {
  return {
    id,
    title: `Задача ${id}`,
    status,
    owner: '',
    branch: '',
    updated: '2026-11-19T10:00:00Z',
    path: `/repo/.kanban/tasks/${id}.md`,
    inBranch: false,
    ...extra
  };
}

const roles = { reviewer: 'rev', verifier: 'ver', dispatcher: 'disp' };

test('deliveryKey совместим с плагином: id:status:updated (+owner для todo)', () => {
  assert.equal(deliveryKey(card('7', 'ready'), 'ready'), '7:ready:2026-11-19T10:00:00Z');
  assert.equal(
    deliveryKey(card('1', 'todo', { owner: 'session-1' }), 'todo'),
    '1:todo:2026-11-19T10:00:00Z:session-1'
  );
});

test('planNotices: асайн, ревью, тесты, ready, возврат', () => {
  const before = new Map([
    ['1', card('1', 'todo')],
    ['2', card('2', 'in-progress', { owner: 'worker' })],
    ['3', card('3', 'in-progress')],
    ['4', card('4', 'ready')],
    ['5', card('5', 'in-progress', { owner: 'worker' })]
  ]);
  const next = new Map([
    ['1', card('1', 'todo', { owner: 'worker' })],
    ['2', card('2', 'in-review', { owner: 'worker' })],
    ['3', card('3', 'testing')],
    ['4', card('4', 'ready')],
    ['5', card('5', 'in-progress', { owner: 'worker', updated: '2026-11-19T11:00:00Z' })]
  ]);
  const notices = planNotices(before, next, roles);
  assert.deepEqual(notices.map((item) => item.kind).sort(), ['assign', 'review', 'test'].sort());
  const review = notices.find((item) => item.kind === 'review');
  assert.equal(review.sessionId, 'rev');

  const testing = planNotices(new Map([['3', card('3', 'in-progress')]]), new Map([['3', card('3', 'testing')]]), roles);
  assert.equal(testing[0].sessionId, 'ver');
  const ready = planNotices(new Map([['4', card('4', 'in-progress')]]), new Map([['4', card('4', 'ready')]]), roles);
  assert.equal(ready[0].sessionId, 'disp');

  const returned = planNotices(
    new Map([['8', card('8', 'in-review', { owner: 'worker' })]]),
    new Map([['8', card('8', 'in-progress', { owner: 'worker', updated: '2026-11-19T12:00:00Z' })]]),
    roles
  );
  assert.equal(returned[0].kind, 'returned');
  assert.equal(returned[0].sessionId, 'worker');
});

test('dispatchNotices: состояние id:status:updated, без дублей', async () => {
  const state = {};
  const delivered = [];
  const ports = {
    async readState() {
      return state;
    },
    async writeState(next) {
      Object.assign(state, next);
    },
    async deliver(notices) {
      delivered.push(...notices.map((item) => item.key));
      return notices.map((item) => item.key);
    }
  };
  const before = new Map();
  const next = new Map([['7', card('7', 'ready')]]);
  const first = await dispatchNotices(before, next, roles, ports);
  assert.equal(first.delivered.length, 1);
  assert.ok(state['7:ready:2026-11-19T10:00:00Z']);
  assert.equal(delivered.length, 1);

  // Тот же ключ повторно не доставляется.
  const second = await dispatchNotices(before, next, roles, ports);
  assert.equal(second.delivered.length, 0);
  assert.equal(delivered.length, 1);

  // Новая версия карточки — новый наряд.
  const newer = new Map([['7', card('7', 'ready', { updated: '2026-11-19T11:00:00Z' })]]);
  const third = await dispatchNotices(before, newer, roles, ports);
  assert.equal(third.delivered.length, 1);
});

test('dispatchNotices: ошибка доставки не пишет ключ, повтор возможен', async () => {
  const state = {};
  let attempts = 0;
  const ports = {
    async readState() {
      return state;
    },
    async writeState(next) {
      Object.assign(state, next);
    },
    async deliver() {
      attempts += 1;
      return [];
    }
  };
  const next = new Map([['9', card('9', 'ready')]]);
  const result = await dispatchNotices(new Map(), next, roles, ports);
  assert.equal(result.delivered.length, 0);
  assert.equal(result.failed.length, 1);
  assert.deepEqual(state, {});
  await dispatchNotices(new Map(), next, roles, ports);
  assert.equal(attempts, 2);
});

test('совместимость: реальный .watcher-state.json плагина гасит доставку', async () => {
  const { readFile } = await import('node:fs/promises');
  const state = JSON.parse(
    await readFile(new URL('./fixtures/watcher-state.json', import.meta.url), 'utf8')
  );
  let delivered = 0;
  const ports = {
    async readState() {
      return state;
    },
    async writeState() {},
    async deliver(notices) {
      delivered += notices.length;
      return notices.map((item) => item.key);
    }
  };
  const next = new Map([['007', card('007', 'ready')]]);
  const result = await dispatchNotices(new Map([['007', card('007', 'in-progress')]]), next, roles, ports);
  assert.equal(result.planned.length, 1);
  assert.equal(result.delivered.length, 0, 'ключ плагина уже отмечен');
  assert.equal(delivered, 0);

  const assignState = JSON.parse(
    await readFile(new URL('./fixtures/watcher-state.json', import.meta.url), 'utf8')
  );
  const assignNext = new Map([
    [
      '001',
      card('001', 'todo', {
        owner: 'session-93db5d00-8999-4ddd-9454-714f8dd85042',
        updated: '2026-11-09T16:25:22Z'
      })
    ]
  ]);
  let assignDelivered = 0;
  const assignResult = await dispatchNotices(new Map(), assignNext, roles, {
    readState: async () => assignState,
    writeState: async () => undefined,
    deliver: async (notices) => {
      assignDelivered += notices.length;
      return notices.map((item) => item.key);
    }
  });
  assert.equal(assignResult.delivered.length, 0, 'реальный assignment-ключ плагина');
  assert.equal(assignDelivered, 0);
});
