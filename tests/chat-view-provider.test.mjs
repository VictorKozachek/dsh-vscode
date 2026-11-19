import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./helpers/ts-loader.mjs', import.meta.url);
const { ChatViewProvider } = await import('../extension/src/views/chatViewProvider.ts');

test('ChatViewProvider: setChat после view сразу отдаёт активную сессию', async () => {
  const provider = new ChatViewProvider({
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    state: () => ({
      workspaceName: 'ws',
      model: 'deepseek-chat',
      sandbox: 'workspace-write',
      approval: 'ask',
      locale: 'ru'
    })
  });
  const posted = [];
  let webviewListener;
  const view = {
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri) => uri,
      postMessage: async (message) => {
        posted.push(message);
        return true;
      },
      onDidReceiveMessage(listener) {
        webviewListener = listener;
        return { dispose() {} };
      }
    },
    onDidDispose: () => ({ dispose() {} })
  };

  // Событие сессии произошло ДО открытия view: контроллер ждёт.
  provider.resolveWebviewView(view);
  assert.equal(typeof webviewListener, 'function');
  assert.equal(posted.length, 0, 'без контроллера ещё нечего синхронизировать');

  const chat = {
    calls: 0,
    syncNow() {
      this.calls += 1;
      void provider.postMessage({
        type: 'chatSession',
        session: {
          sessionId: 'session-6b8d090d-8852-4f60',
          title: 'Оркестратор',
          model: 'deepseek-chat',
          preset: 'standard',
          status: 'active',
          historyState: 'empty'
        }
      });
      void provider.postMessage({ type: 'composerDraft', text: '' });
    }
  };
  provider.setChat(chat);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(chat.calls, 1, 'setChat синхронизирует текущую сессию');
  const session = posted.find((message) => message.type === 'chatSession');
  assert.equal(session.session.sessionId, 'session-6b8d090d-8852-4f60');
  assert.equal(session.session.title, 'Оркестратор');
  const draft = posted.find((message) => message.type === 'composerDraft');
  assert.equal(draft.text, '');
  provider.dispose();
});
