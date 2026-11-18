import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LAYOUT_HINT_KEY,
  MOVE_RIGHT_COMMANDS,
  focusDsh,
  moveDshToRight,
  showLayoutHint
} from '../extension/src/views/layout.ts';

function ports({ execute, answer } = {}) {
  const messages = [];
  const commands = [];
  return {
    messages,
    commands,
    async executeCommand(command, ...args) {
      commands.push([command, ...args]);
      if (execute !== undefined) {
        return execute(command, ...args);
      }
      throw new Error('command not found');
    },
    async showInformationMessage(message, ...actions) {
      messages.push({ message, actions });
      return typeof answer === 'function' ? answer(message, actions) : answer;
    },
    log() {}
  };
}

test('moveDshToRight: команда + verify → moved', async () => {
  const used = [];
  const p = ports({
    execute: (command) => {
      used.push(command);
      if (command === MOVE_RIGHT_COMMANDS[1].command) {
        return undefined;
      }
      throw new Error('not found');
    }
  });
  p.verifyMoved = () => true;
  assert.equal(await moveDshToRight(p), 'moved');
  assert.deepEqual(used, [MOVE_RIGHT_COMMANDS[0].command, MOVE_RIGHT_COMMANDS[1].command]);
  assert.equal(p.messages.length, 0);
});

test('moveDshToRight: команда резолвится, но положение не подтверждено → manual', async () => {
  const p = ports({ execute: () => undefined });
  p.verifyMoved = () => false;
  assert.equal(await moveDshToRight(p), 'manual');
  assert.ok(p.messages.some(({ message }) => /Перетащите иконку DSH/.test(message)));
});

test('moveDshToRight: без verify не объявляет moved (защита от false-positive)', async () => {
  const p = ports({ execute: () => undefined });
  assert.equal(await moveDshToRight(p), 'manual');
});

test('moveDshToRight: все команды недоступны → инструкция (fallback)', async () => {
  const p = ports();
  assert.equal(await moveDshToRight(p), 'manual');
  assert.equal(p.messages.length, 1);
  assert.match(p.messages[0].message, /Перетащите иконку DSH/);
  assert.deepEqual(p.messages[0].actions, ['Понятно']);
});

test('focusDsh: фокусирует контейнер, ошибку не бросает', async () => {
  const p = ports({ execute: () => undefined });
  await focusDsh(p);
  assert.equal(p.commands[0][0], 'workbench.view.extension.dsh');
  const failing = ports();
  await focusDsh(failing);
});

test('showLayoutHint: одноразовая подсказка, «Больше не показывать» сохраняется', async () => {
  const stored = new Map();
  const storage = {
    get: (key) => stored.get(key),
    async set(key, value) {
      stored.set(key, value);
    }
  };
  const p = ports({ answer: 'Больше не показывать' });
  assert.equal(await showLayoutHint(p, storage), 'shown');
  assert.equal(stored.get(LAYOUT_HINT_KEY), true);

  const second = ports({ answer: 'Как?' });
  assert.equal(await showLayoutHint(second, storage), 'skipped');
  assert.equal(second.messages.length, 0);

  const dismissed = new Map();
  const dismissStorage = { get: (k) => dismissed.get(k), set: async (k, v) => dismissed.set(k, v) };
  const first = ports({ answer: undefined });
  assert.equal(await showLayoutHint(first, dismissStorage), 'shown');
  assert.equal(dismissed.get(LAYOUT_HINT_KEY), true, 'dismiss тоже помечает подсказку');
  const again = ports({ answer: undefined });
  assert.equal(await showLayoutHint(again, dismissStorage), 'skipped');
});

test('showLayoutHint: «Как?» показывает инструкцию через fallback', async () => {
  const stored = new Map();
  const storage = { get: () => undefined, set: async (k, v) => stored.set(k, v) };
  const p = ports({ answer: (message) => (message.startsWith('DSH можно') ? 'Как?' : 'Понятно') });
  await showLayoutHint(p, storage);
  assert.ok(p.commands.some(([command]) => command.includes('move')));
  assert.ok(p.messages.some(({ message }) => /Перетащите иконку DSH/.test(message)));
  assert.equal(stored.get(LAYOUT_HINT_KEY), true, 'подсказка помечена после первого показа');
});
