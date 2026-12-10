/**
 * Панель Sessions (#022): `TreeDataProvider` поверх `SessionsController`.
 *
 * Никаких HTTP-вызовов: данные и действия идут через `SessionManager` (#007).
 * Дерево показывает группы по дате, бейджи active/idle, ошибку рантайма с
 * «Повторить» и пустое состояние (`viewsWelcome`). Клик по сессии делает её
 * активной; контекстное меню — Resume/Stop/Rename/Delete/Open Transcript.
 */

import * as vscode from 'vscode';

import type { SessionManager } from '../sessions/sessionManager';
import { SessionsController } from './sessionsController';
import { SessionManagerSource } from './sessionsSource';
import type { DshSessionSummary } from '@dsh-vscode/protocol';
import { buildSessionsNodes, type SessionsNode } from './sessionsNodes';
import { appCandidates } from '../workspace/sync';
import {
  sessionsFilterFromSetting,
  type SessionsFilter,
  type SessionsViewState
} from './sessionsModel';

/** Идентификаторы панели и команд. */
export const SESSIONS_VIEW_ID = 'dsh.sessions';
export const SESSIONS_COMMANDS = {
  create: 'dsh.sessions.create',
  refresh: 'dsh.sessions.refresh',
  select: 'dsh.sessions.select',
  resume: 'dsh.sessions.resume',
  stop: 'dsh.sessions.stop',
  rename: 'dsh.sessions.rename',
  remove: 'dsh.sessions.delete',
  openTranscript: 'dsh.sessions.openTranscript',
  search: 'dsh.sessions.search',
  toggleRoles: 'dsh.sessions.toggleRoles',
  openInApp: 'dsh.sessions.openInApp'
} as const;

export interface SessionsViewOptions {
  readonly getManager: () => SessionManager | null;
  readonly log: (line: string) => void;
  /** Исторические сессии из хранилища DSH (#025). */
  readonly getStoredSessions?: (() => Promise<readonly DshSessionSummary[]>) | undefined;
  /** Открыть read-only историю сессии из хранилища (#025). */
  readonly openTranscript?: ((sessionId: string) => Promise<void>) | undefined;
  /** Выбор сессии в списке — хук для большого чата (#032). */
  readonly onSessionSelected?: ((sessionId: string) => void) | undefined;
  /** Состояние синхронизации воркспейса (#030) для заголовка панели. */
  readonly getSyncState?: (() => string | undefined) | undefined;
}

const HISTORY_SCHEME = 'dsh-session-history';
const historyTexts = new Map<string, string>();
let historyEmitter: vscode.EventEmitter<vscode.Uri> | undefined;


class SessionHistoryProvider implements vscode.TextDocumentContentProvider {
  readonly onDidChange = (listener: (uri: vscode.Uri) => void): vscode.Disposable => {
    historyEmitter ??= new vscode.EventEmitter<vscode.Uri>();
    return historyEmitter.event(listener);
  };
  provideTextDocumentContent(uri: vscode.Uri): string {
    return historyTexts.get(uri.path.replace(/^\//, '')) ?? '';
  }
}

/** Обновить текст уже открытого read-only транскрипта (#034). */
export function updateSessionHistory(sessionId: string, text: string): void {
  const id = sessionId.replace(/^session-/, '');
  if (!historyTexts.has(id)) {
    return;
  }
  historyTexts.set(id, text);
  historyEmitter?.fire(vscode.Uri.parse(`${HISTORY_SCHEME}:/${id}`));
}

/** Открыть историю сессии как read-only virtual document. */
export async function openSessionHistory(sessionId: string, text: string): Promise<void> {
  const id = sessionId.replace(/^session-/, '');
  historyTexts.set(id, text);
  historyEmitter?.fire(vscode.Uri.parse(`${HISTORY_SCHEME}:/${id}`));
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.parse(`${HISTORY_SCHEME}:/${id}`)
  );
  await vscode.window.showTextDocument(document, { preview: false });
}

/** Сессия выбрана в списке — хук для большого чата (#032). */
export interface SessionsViewSelectionOptions {
  readonly onSessionSelected?: ((sessionId: string) => void) | undefined;
}

/** Выбор сессии в списке — хук для большого чата (#032). */
export interface SessionsViewOptionsExtra {
  readonly onSessionSelected?: ((sessionId: string) => void) | undefined;
}

type TreeNode = SessionsNode;

/** Провайдер дерева: рендерит состояние контроллера. */
export class SessionsTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  readonly #listeners = new Set<(node?: TreeNode) => void>();
  #state: SessionsViewState = { kind: 'loading', groups: [] };

  readonly onDidChangeTreeData = (listener: (node?: TreeNode) => void): vscode.Disposable => {
    this.#listeners.add(listener);
    return {
      dispose: () => {
        this.#listeners.delete(listener);
      }
    };
  };

  /** Состояние для тестов. */
  get state(): SessionsViewState {
    return this.#state;
  }

  render(state: SessionsViewState): void {
    this.#state = state;
    for (const listener of this.#listeners) {
      listener();
    }
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (element === undefined || element.kind === 'message') {
      return [...buildSessionsNodes(this.#state)];
    }
    if (element.kind === 'group') {
      return element.group.items.map((item) => ({ kind: 'session', item }));
    }
    return [];
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(node.group.label, vscode.TreeItemCollapsibleState.Expanded);
      item.contextValue = 'dshSessionGroup';
      return item;
    }
    if (node.kind === 'message') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon(node.themeIcon);
      if (node.description !== undefined) {
        item.description = node.description;
      }
      if (node.tooltip !== undefined) {
        item.tooltip = node.tooltip;
      }
      if (node.command !== undefined) {
        item.command = node.command;
      }
      return item;
    }

    const item = new vscode.TreeItem(node.item.label, vscode.TreeItemCollapsibleState.None);
    item.id = node.item.id;
    item.description = node.item.description;
    item.tooltip = node.item.tooltip;
    item.contextValue = node.item.contextValue;
    item.iconPath = new vscode.ThemeIcon(
      node.item.badge === 'active'
        ? 'pass-filled'
        : node.item.badge === 'error'
          ? 'error'
          : node.item.role !== undefined
            ? 'account'
            : 'circle-outline'
    );
    item.command = {
      command: SESSIONS_COMMANDS.select,
      title: 'Сделать активной',
      arguments: [node.item.id]
    };
    return item;
  }
}

/** Уведомление панели о появлении менеджера (#011 вызывает после setSessionManager). */
let notifyManagerChanged: (() => void) | undefined;
let notifyStoredChanged: (() => void) | undefined;

/** Уведомить панель об изменении каталога сессий (watcher #025). */
export function notifyStoredSessionsChanged(): void {
  notifyStoredChanged?.();
}

/** Сообщить панели, что `SessionManager` появился/сменился. */
export function notifySessionsManagerChanged(): void {
  notifyManagerChanged?.();
}

/** Подключает панель Sessions к расширению. */
export function registerSessionsView(
  context: vscode.ExtensionContext,
  options: SessionsViewOptions
): vscode.Disposable & { setSyncState?: ((state: string) => void) | undefined } {
  const provider = new SessionsTreeProvider();
  const treeView = vscode.window.createTreeView(SESSIONS_VIEW_ID, {
    treeDataProvider: provider,
    showCollapseAll: false
  });
  treeView.description = options.getSyncState?.() ?? '';

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      HISTORY_SCHEME,
      new SessionHistoryProvider()
    )
  );
  const source = new SessionManagerSource(options.getManager, {
    ...(options.getStoredSessions === undefined
      ? {}
      : { getStoredSessions: options.getStoredSessions }),
    ...(options.openTranscript === undefined ? {} : { openTranscript: options.openTranscript })
  });
  notifyManagerChanged = () => {
    source.refreshManager();
  };
  notifyStoredChanged = () => {
    void controller.refreshIfVisible();
  };
  const configuration = vscode.workspace.getConfiguration('dsh');
  const filterSetting = (): SessionsFilter =>
    sessionsFilterFromSetting(configuration.get('sessions.filter'));
  const controller = new SessionsController({
    source,
    view: { render: (state) => provider.render(state) },
    logger: options.log,
    getFilter: filterSetting,
    setFilter: async (filter) => {
      await configuration.update(
        'sessions.filter',
        filter,
        vscode.ConfigurationTarget.Workspace
      );
    },
    getQuery: () => context.workspaceState?.get<string>('dsh.sessions.query'),
    setQuery: async (query) => {
      await context.workspaceState?.update('dsh.sessions.query', query);
    }
  });

  const notify = async (message: string): Promise<void> => {
    await vscode.window.showInformationMessage(message);
  };

  const commands: vscode.Disposable[] = [
    vscode.commands.registerCommand(SESSIONS_COMMANDS.create, async () => {
      // После слияния #023 «+» открывает полноценный диалог New Session
      // (пресет/модель/sandbox/approval), а не заглушку с inputBox.
      await vscode.commands.executeCommand('dsh.newSession');
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.refresh, async () => {
      await controller.refresh();
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.select, async (sessionId: unknown) => {
      if (typeof sessionId === 'string' && sessionId !== '') {
        await controller.select(sessionId);
        options.onSessionSelected?.(sessionId);
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.resume, async (node: unknown) => {
      const sessionId = idOf(node);
      if (sessionId !== undefined) {
        await controller.select(sessionId);
        options.onSessionSelected?.(sessionId);
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.stop, async () => {
      await controller.stopSession();
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.rename, async (node: unknown) => {
      const sessionId = idOf(node);
      if (sessionId === undefined) {
        return;
      }
      const title = await vscode.window.showInputBox({
        prompt: 'Новое имя сессии',
        value: '',
        ignoreFocusOut: true
      });
      if (title === undefined || title.trim() === '') {
        return;
      }
      const ok = await controller.rename(sessionId, title.trim());
      if (!ok) {
        await notify('DSH: переименование сессии пока не поддерживается рантаймом.');
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.remove, async (node: unknown) => {
      const sessionId = idOf(node);
      if (sessionId === undefined) {
        return;
      }
      const answer = await vscode.window.showWarningMessage(
        `Удалить сессию ${sessionId.slice(0, 8)}? Это действие нельзя отменить.`,
        { modal: true },
        'Удалить'
      );
      if (answer !== 'Удалить') {
        return;
      }
      const ok = await controller.remove(sessionId);
      if (!ok) {
        await notify('DSH: удаление сессии пока не поддерживается рантаймом.');
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.openTranscript, async (node: unknown) => {
      const sessionId = idOf(node);
      if (sessionId === undefined) {
        return;
      }
      const ok = await controller.openTranscript(sessionId);
      if (!ok) {
        await notify('DSH: транскрипт сессии недоступен.');
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.openInApp, async () => {
      // Занятая сессия: запись запрещена, но её можно открыть в приложении DSH.
      let appPath: string | undefined;
      for (const candidate of appCandidates({
        platform: process.platform,
        ...(process.env['LOCALAPPDATA'] === undefined
          ? {}
          : { localAppData: process.env['LOCALAPPDATA'] })
      })) {
        try {
          await vscode.workspace.fs.stat(vscode.Uri.file(candidate));
          appPath = candidate;
          break;
        } catch {
          // кандидата нет
        }
      }
      if (appPath === undefined) {
        await notify('DSH: приложение не найдено — установите его или укажите путь в настройках.');
        return;
      }
      if (typeof vscode.env?.openExternal !== 'function') {
        await notify(`DSH: откройте сессию в приложении: ${appPath}`);
        return;
      }
      try {
        await vscode.env.openExternal(vscode.Uri.file(appPath));
      } catch (error) {
        await notify(
          `DSH: не удалось открыть приложение ${appPath}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.search, async () => {
      const query = await vscode.window.showInputBox({
        prompt: 'Поиск сессий по названию',
        value: controller.query,
        placeHolder: 'Введите часть названия или пусто, чтобы сбросить'
      });
      if (query === undefined) {
        return;
      }
      await controller.setQuery(query);
    }),
    vscode.commands.registerCommand(SESSIONS_COMMANDS.toggleRoles, async () => {
      await controller.toggleRoles();
    })
  ];

  const updateContext = async (): Promise<void> => {
    const state = provider.state;
    await vscode.commands.executeCommand('setContext', 'dsh.sessions.empty', state.kind === 'empty');
    await vscode.commands.executeCommand('setContext', 'dsh.sessions.error', state.kind === 'error');
    await vscode.commands.executeCommand('setContext', 'dsh.sessions.filter', controller.filter);
    await vscode.commands.executeCommand(
      'setContext',
      'dsh.sessions.rolesHidden',
      controller.filter === 'mine'
    );
  };
  provider.onDidChangeTreeData(() => {
    void updateContext();
  });

  controller.start();
  // Fallback-опрос — только при открытой панели: если она скрыта, таймер не
  // крутится (и не держит extension host/тесты).
  controller.setVisible(treeView.visible === true);
  void updateContext();

  const visibility = treeView.onDidChangeVisibility?.((event: { visible: boolean }) => {
    controller.setVisible(event.visible);
  });

  // Изменение настройки фильтра в Settings тоже применяется без перезапуска.
  const configurationListener = vscode.workspace.onDidChangeConfiguration?.((event) => {
    if (event.affectsConfiguration('dsh.sessions.filter')) {
      void controller.setFilter(filterSetting(), false);
    }
  });

  return {
    setSyncState(state: string): void {
      treeView.description = state;
    },
    dispose(): void {
      visibility?.dispose();
      configurationListener?.dispose();
      notifyManagerChanged = undefined;
      notifyStoredChanged = undefined;
      controller.dispose();
      for (const command of commands) {
        command.dispose();
      }
      treeView.dispose();
      void context;
    }
  };
}

/** id сессии из аргумента команды (TreeItem-узел или строка). */
function idOf(node: unknown): string | undefined {
  if (typeof node === 'string' && node !== '') {
    return node;
  }
  if (typeof node === 'object' && node !== null) {
    const item = (node as { item?: { id?: unknown } }).item;
    if (item !== undefined && typeof item.id === 'string' && item.id !== '') {
      return item.id;
    }
  }
  return undefined;
}
