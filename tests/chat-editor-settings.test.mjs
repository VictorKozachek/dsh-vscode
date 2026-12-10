import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseChatEditorOpenMode,
  shouldOpenEditorPanel
} from '../extension/src/views/chatEditorSettings.ts';

test('dsh.chat.editorOpen: onSessionSelect/always/manual', () => {
  assert.equal(shouldOpenEditorPanel('onSessionSelect', 'sessionSelect'), true);
  assert.equal(shouldOpenEditorPanel('onSessionSelect', 'activate'), false);
  assert.equal(shouldOpenEditorPanel('manual', 'sessionSelect'), false);
  assert.equal(shouldOpenEditorPanel('always', 'activate'), true);
  assert.equal(shouldOpenEditorPanel('always', 'sessionSelect'), true);
  // Новая сессия открывает панель в любом режиме.
  assert.equal(shouldOpenEditorPanel('manual', 'newSession'), true);
  assert.equal(shouldOpenEditorPanel('onSessionSelect', 'newSession'), true);
});

test('parseChatEditorOpenMode: неизвестное значение → onSessionSelect', () => {
  assert.equal(parseChatEditorOpenMode('always'), 'always');
  assert.equal(parseChatEditorOpenMode('manual'), 'manual');
  assert.equal(parseChatEditorOpenMode('bogus'), 'onSessionSelect');
  assert.equal(parseChatEditorOpenMode(undefined), 'onSessionSelect');
});
