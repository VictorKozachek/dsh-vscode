import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';

register('./helpers/ts-loader.mjs', import.meta.url);
const {
  formatRelativeTime,
  isActivationKey,
  isOwnRowEventTarget,
  nextRowIndex,
  RELATIVE_TIME_REFRESH_MS,
  SESSION_ACTION_LABELS
} = await import('../webview/src/sessions/sessionsModel.ts');

const ROOT = process.cwd();
const extensionRequire = createRequire(path.join(ROOT, 'extension', 'package.json'));
const webviewRequire = createRequire(path.join(ROOT, 'webview', 'package.json'));
const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'dsh-sessions-render-'));
after(() => rm(tmpRoot, { recursive: true, force: true }));

/** Собирает TSX-панель esbuild'ом и рендерит её через react-dom/server. */
async function renderPanel(props) {
  const outfile = path.join(tmpRoot, 'SessionsPanel.mjs');
  if (!(await readFile(outfile, 'utf8').catch(() => null))) {
    // Временный каталог в os.tmpdir(); node_modules-симлинк нужен, чтобы
    // external react/react-dom резолвились из webview и компонент с
    // react-dom/server делили один инстанс React.
    await symlink(path.join(ROOT, 'webview', 'node_modules'), path.join(tmpRoot, 'node_modules'), 'dir');
    const { build } = await import(pathToFileURL(extensionRequire.resolve('esbuild')).href);
    const result = await build({
      entryPoints: [path.join(ROOT, 'webview/src/sessions/SessionsPanel.tsx')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime'],
      write: false
    });
    await writeFile(outfile, result.outputFiles[0].text);
  }
  const ReactModule = await import(pathToFileURL(webviewRequire.resolve('react')).href);
  const React = ReactModule.default ?? ReactModule;
  const server = await import(pathToFileURL(webviewRequire.resolve('react-dom/server')).href);
  const renderToStaticMarkup = server.renderToStaticMarkup ?? server.default?.renderToStaticMarkup;
  const { SessionsPanel } = await import(pathToFileURL(outfile).href);
  return renderToStaticMarkup(React.createElement(SessionsPanel, props));
}

const NOW = Date.now();
const group = {
  workspaceName: 'dsh-rust',
  activeId: 's1',
  sessions: [
    {
      id: 's1',
      title: 'Моя сессия',
      updatedAt: new Date(NOW - 2 * 60_000).toISOString(),
      active: true,
      actions: ['rename', 'stop']
    },
    {
      id: 's2',
      title: 'Сессия из приложения',
      updatedAt: new Date(NOW - 4 * 24 * 3_600_000).toISOString(),
      active: false,
      actions: ['rename']
    }
  ]
};

test('#026: render SessionsPanel — группа, строки, ARIA и относительное время', async () => {
  const html = await renderPanel({
    group,
    onSelect: () => undefined,
    onAction: () => undefined,
    onRefresh: () => undefined,
    onClose: () => undefined
  });

  assert.match(html, /aria-label="Сессии DSH"/);
  assert.match(html, /dsh-sessions__folder/);
  assert.match(html, /dsh-rust/);
  assert.match(html, /<input[^>]*type="search"[^>]*aria-label="Поиск сессий"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /aria-label="Список сессий"/);
  assert.match(html, /role="option"/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /dsh-sessions__row--active/);
  assert.match(html, /Моя сессия/);
  assert.match(html, /активна/);
  assert.match(html, /2 мин/);
  assert.match(html, /4 д/);
  assert.match(html, /<time[^>]*dateTime="/);
  assert.match(html, /onSelect|data-session-row/);
  assert.match(html, /✎/);
  assert.match(html, /■/);
  assert.match(html, /aria-label="Переименовать"/);
  assert.match(html, /aria-label="Остановить"/);
  assert.equal(SESSION_ACTION_LABELS.rename, 'Переименовать');
  assert.equal(SESSION_ACTION_LABELS.stop, 'Остановить');
  assert.equal(SESSION_ACTION_LABELS.delete, 'Удалить');
});

test('#026: render SessionsPanel — пустое состояние и ошибка', async () => {
  const empty = await renderPanel({
    group: { workspaceName: 'ws', sessions: [], activeId: null },
    onSelect: () => undefined,
    onAction: () => undefined,
    onRefresh: () => undefined,
    onClose: () => undefined
  });
  assert.match(empty, /Сессий нет — создайте первую/);
  assert.match(empty, /role="listbox"/);

  const error = await renderPanel({
    group: { workspaceName: 'ws', sessions: [], activeId: null, error: 'ACP недоступен' },
    onSelect: () => undefined,
    onAction: () => undefined,
    onRefresh: () => undefined,
    onClose: () => undefined
  });
  assert.match(error, /role="alert"/);
  assert.match(error, /ACP недоступен/);
});

test('#026: относительное время — границы и обновление раз в минуту', () => {
  const now = new Date('2026-11-17T12:00:00Z');
  const at = (ms) => formatRelativeTime(new Date(now.getTime() - ms).toISOString(), now).text;
  assert.equal(at(0), 'сейчас');
  assert.equal(at(59_000), 'сейчас');
  assert.equal(at(60_000), '1 мин');
  assert.equal(at(59 * 60_000), '59 мин');
  assert.equal(at(60 * 60_000), '1 ч');
  assert.equal(at(23 * 3_600_000), '23 ч');
  assert.equal(at(24 * 3_600_000), '1 д');
  assert.equal(at(29 * 86_400_000), '29 д');
  assert.equal(at(30 * 86_400_000), '1 мес');
  assert.equal(at(330 * 86_400_000), '11 мес');
  assert.equal(at(365 * 86_400_000), '1 г');
  assert.equal(
    formatRelativeTime(new Date(now.getTime() + 60_000).toISOString(), now).text,
    'сейчас',
    'будущее не показывает отрицательное время'
  );
  assert.equal(formatRelativeTime('не дата', now).text, '—');
  assert.equal(RELATIVE_TIME_REFRESH_MS, 60_000);
});

test('#026: клавиатура — Enter/Space активируют, стрелки зажимаются', () => {
  assert.equal(isActivationKey('Enter'), true);
  const row = { name: 'row' };
  const button = { name: 'button' };
  assert.equal(isOwnRowEventTarget(row, row), true, 'событие самой строки');
  assert.equal(isOwnRowEventTarget(button, row), false, 'событие кнопки не переключает сессию');
  assert.equal(isActivationKey(' '), true);
  assert.equal(isActivationKey('ArrowDown'), false);
  assert.equal(nextRowIndex(-1, 3, 1), 0);
  assert.equal(nextRowIndex(-1, 3, -1), 2);
  assert.equal(nextRowIndex(0, 3, 1), 1);
  assert.equal(nextRowIndex(2, 3, 1), 2);
  assert.equal(nextRowIndex(0, 3, -1), 0);
  assert.equal(nextRowIndex(1, 3, -1), 0);
  assert.equal(nextRowIndex(0, 0, 1), -1);
});

test('#026: стили панели используют токены VS Code для light/dark', async () => {
  const css = await readFile(path.join(ROOT, 'webview/src/styles.css'), 'utf8');
  const start = css.indexOf('/* --- Sessions list (#026)');
  assert.ok(start >= 0, 'блок стилей панели найден');
  const block = css.slice(start, css.indexOf('/* --- Kanban board', start));
  assert.match(
    block,
    /\.dsh-sessions__search::placeholder\s*\{[^}]*var\(--vscode-input-placeholderForeground/,
    'плейсхолдер поиска берёт токен темы (контраст в dark)'
  );
  for (const token of [
    'var(--vscode-foreground)',
    'var(--vscode-descriptionForeground)',
    'var(--vscode-list-hoverBackground)',
    'var(--vscode-list-activeSelectionBackground)',
    'var(--vscode-list-activeSelectionForeground)',
    'var(--vscode-focusBorder)',
    'var(--vscode-input-background)',
    'var(--vscode-errorForeground'
  ]) {
    assert.ok(block.includes(token), `токен ${token}`);
  }
  assert.doesNotMatch(block, /background:\s*#[0-9a-f]{3,6}/i, 'нет жёстких фонов');
});
