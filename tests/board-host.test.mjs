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
  for (const kind of ['boardRefresh', 'boardInstall', 'boardCreate', 'boardOpenCard']) {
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
});
