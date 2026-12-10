import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

/** Проверка, что доска смонтирована в webview, а не лежит мёртвым кодом. */
test('App монтирует Board и обрабатывает boardOpen/действия', async () => {
  const source = await readFile(
    new URL('../webview/src/App.tsx', import.meta.url),
    'utf8'
  );
  assert.match(source, /import \{ Board \} from '\.\/board\/Board'/);
  assert.match(source, /case 'boardOpen'/);
  assert.match(source, /setBoardData\(message\.data/);
  assert.match(source, /<Board/);
  for (const kind of [
    'boardRefresh',
    'boardInstall',
    'boardHidePlugin',
    'boardCreate',
    'boardOpenCard'
  ]) {
    assert.match(source, new RegExp(`type: '${kind}'`), `действие ${kind}`);
  }
  assert.match(source, /onOpenCard=/, 'клик по карточке');
  assert.match(source, /Закрыть доску/, 'закрытие доски');
});

test('Board показывает статус плагина, установку и встроенный режим', async () => {
  const source = await readFile(
    new URL('../webview/src/board/Board.tsx', import.meta.url),
    'utf8'
  );
  assert.match(source, /плагин DSH активен/);
  assert.match(source, /плагин не установлен/);
  assert.match(source, /источник: \$\{data\.plugin\.source\}/, 'источник установки в UI');
  assert.match(source, /onInstall/);
  assert.match(source, /Работать со встроенной доской/);
  assert.match(source, /onCreateBoard/);
  assert.match(source, /createBoard|нет `\.kanban\/tasks`/);
});

test('баннер плагина живёт в App (до перезагрузки) и закрытие шлёт boardClose', async () => {
  const app = await readFile(new URL('../webview/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /boardPluginHidden/);
  assert.match(app, /pluginBannerHidden=\{boardPluginHidden\}/);
  assert.match(app, /onHidePlugin=/, 'скрытие поднято в App');
  assert.match(app, /bannerHidden === true/, 'скрытие восстанавливается из host #042');
  assert.match(app, /type: 'boardHidePlugin'/, 'скрытие сообщает host #042');
  assert.match(app, /type: 'boardClose'/, 'закрытие сообщает host');

  const extension = await readFile(new URL('../extension/src/extension.ts', import.meta.url), 'utf8');
  assert.match(extension, /boardVisible = true/);
  assert.match(extension, /boardVisible = false/);
  assert.match(extension, /if \(boardVisible && lastBoardData/, 'watcher не открывает закрытую доску');
  const focusAt = extension.indexOf("ChatViewProvider.viewType}.focus");
  const postAt = extension.indexOf('await postKanbanBoard();');
  assert.ok(focusAt !== -1 && postAt !== -1 && focusAt < postAt, 'фокус до boardOpen');
});

test('Board: действия задач и новая задача отправляются в host', async () => {
  const board = await readFile(new URL('../webview/src/board/Board.tsx', import.meta.url), 'utf8');
  for (const label of ['В работу', 'В backlog', 'Влить', 'Новая задача', 'Инфо о ветке', 'Диф']) {
    assert.match(board, new RegExp(label), `кнопка ${label}`);
  }
  assert.match(board, /onAction\?\.\(card, 'promote'\)/);
  assert.match(board, /onNewTask/);

  const app = await readFile(new URL('../webview/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /type: 'boardAction'/);
  assert.match(app, /type: 'boardNewTask'/);
  assert.match(app, /type: 'boardOpenBranch'/);
  assert.match(app, /type: 'boardOpenDiff'/);

  const extension = await readFile(new URL('../extension/src/extension.ts', import.meta.url), 'utf8');
  assert.match(extension, /runCardAction/, 'скрипты набора');
  assert.match(extension, /runFallbackDispatcher/);
  assert.match(extension, /promptSession/, 'наряды через ACP');
  assert.match(extension, /\.watcher-state\.json/, 'совместимое состояние');
  assert.match(extension, /if \(plugin\.installed\)/, 'при плагине дублей нет');
  assert.match(extension, /dsh\.kanban\.pluginBannerHidden/, 'скрытие баннера в workspaceState');
  assert.match(extension, /installKanbanPluginFromBoard/, 'реальная установка #042');
});

test('большая панель: постоянный tab-bar Chat/Board и кнопка в шапке', async () => {
  const app = await readFile(new URL('../webview/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /editorMode/);
  assert.match(app, /case 'panelMode'/);
  assert.match(app, /dsh-panel-tabs--persistent/);
  assert.match(app, /role="tablist"/);
  assert.match(app, /aria-selected=\{panelTab === 'chat'\}/);
  assert.match(app, /aria-selected=\{panelTab === 'board'\}/);
  assert.match(app, /boardAvailable \? \(/);
  assert.match(app, /localStorage\.getItem\('dsh\.panelTab'\)/);
  assert.match(app, /type: 'showBoard'/);

  const header = await readFile(
    new URL('../webview/src/components/Header.tsx', import.meta.url),
    'utf8'
  );
  assert.match(header, /onShowBoard/);
  assert.match(header, /Показать доску/);

  const editor = await readFile(
    new URL('../extension/src/views/chatEditor.ts', import.meta.url),
    'utf8'
  );
  assert.match(editor, /type: 'panelMode'/);
  assert.match(editor, /boardAvailable/);
});

test('persistence вкладки: host globalState, panelMode не перетирает localStorage', async () => {
  const app = await readFile(new URL('../webview/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /type: 'panelTab'/);
  assert.match(app, /setPanelTab\(message\.activeTab\)/);

  const extension = await readFile(new URL('../extension/src/extension.ts', import.meta.url), 'utf8');
  assert.match(extension, /dsh\.chat\.panelTab:/);
  assert.match(extension, /getActiveTab:/);
  assert.match(extension, /setActiveTab:/);
  assert.match(extension, /onPanelTab/);

  const editor = await readFile(
    new URL('../extension/src/views/chatEditor.ts', import.meta.url),
    'utf8'
  );
  assert.match(editor, /getActiveTab\?\.\(\) \?\?/);
  assert.match(editor, /setActiveTab\(tab: 'chat' \| 'board'\)/);
});

test('reload с активной Board-вкладкой подгружает доску на ready', async () => {
  const editor = await readFile(
    new URL('../extension/src/views/chatEditor.ts', import.meta.url),
    'utf8'
  );
  assert.match(editor, /onBoardRequested/);
  assert.match(editor, /message\.kind === 'ready' && activeTab === 'board'/);
  assert.match(editor, /await this\.#options\.onBoardRequested\?\.\(\)/);

  const extension = await readFile(new URL('../extension/src/extension.ts', import.meta.url), 'utf8');
  assert.match(extension, /onBoardRequested: async \(\) =>/);
  assert.match(extension, /await postKanbanBoard\(\)/);
});

test('persistence панели: webview.setState sessionId и restore без reload html', async () => {
  const api = await readFile(new URL('../webview/src/vscodeApi.ts', import.meta.url), 'utf8');
  assert.match(api, /setWebviewState/);
  assert.match(api, /setState\?\./);
  const app = await readFile(new URL('../webview/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /setWebviewState\(\{ sessionId: message\.session\.sessionId \}\)/);

  const editor = await readFile(
    new URL('../extension/src/views/chatEditor.ts', import.meta.url),
    'utf8'
  );
  assert.match(editor, /restoreSession/);
  assert.match(editor, /this\.#pendingSessionId = this\.#state\.sessionId/);
  assert.match(editor, /await this\.#options\.restoreSession\(sessionId\)/);
  const open = editor.slice(editor.indexOf('async open('), editor.indexOf('async post('));
  assert.ok(!open.includes('webview.html ='), 'открытая панель не перерисовывается');
});

test('dsh.chat.editorOpen=always открывает панель на активации рантайма', async () => {
  const extension = await readFile(new URL('../extension/src/extension.ts', import.meta.url), 'utf8');
  assert.match(extension, /shouldOpenEditorPanel\(openMode, 'activate'\)/);
  assert.match(extension, /preserveFocus: true/);
});
