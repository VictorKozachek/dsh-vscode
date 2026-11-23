import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./helpers/ts-loader.mjs', import.meta.url);
const { ChatEditorController } = await import('../extension/src/views/chatEditor.ts');
const { ViewColumn } = await import('./helpers/vscode-stub.mjs');

test('ChatEditorController: sendMessage уходит в общий ChatController, панель получает ответ', async () => {
  const sent = [];
  const posts = [];
  const chat = {
    syncNow() {
      posts.push('sync');
    },
    send(text) {
      sent.push(text);
    },
    cancel() {},
    retry() {},
    setDraft() {},
    requestNewSession() {}
  };
  const controller = new ChatEditorController({
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    state: () => ({
      workspaceName: 'ws',
      model: 'deepseek-chat',
      sandbox: 'workspace-write',
      approval: 'ask',
      locale: 'ru'
    }),
    chat
  });
  const panel = await controller.open(ViewColumn.Beside);
  // ready от webview → syncNow общего контроллера.
  await panel.listener({ type: 'ready' });
  await panel.listener({ type: 'sendMessage', text: 'привет' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, ['привет'], 'сообщение ушло в ChatController');
  assert.ok(posts.includes('sync'), 'общий контроллер синхронизирован');
  controller.dispose();
});
