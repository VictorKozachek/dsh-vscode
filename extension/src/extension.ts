import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';
import { PROTOCOL_VERSION, type DshSessionSummary } from '@dsh-vscode/protocol';
import { ChatViewProvider } from './views/chatViewProvider';
import { buildSessionsGroupDto } from './views/sessionsPanelData';
import {
  notifySessionsManagerChanged,
  notifyStoredSessionsChanged,
  openSessionHistory,
  registerSessionsView,
  updateSessionHistory
} from './views/sessionsView';
import { LiveSessionLog } from './sync/liveLog';
import { SessionStore } from './sessions/store';
import type { ChatPanelStateDto, SessionsGroupDto } from './views/chatHtml';
import {
  ChatEditorController,
  CHAT_EDITOR_VIEW_TYPE,
  shouldOpenEditorPanel,
  type ChatEditorOpenMode
} from './views/chatEditor';
import { createSessionCommands, type SessionManager } from './sessions/sessionManager';
import { NewSessionController } from './views/newSessionController';
import {
  REMEMBERED_KEY,
  type NewSessionForm,
  type NewSessionValues,
  type RememberedNewSession
} from './views/newSessionModel';
import type { DiffController } from './diff/diffController';
import { PRUNE_WORKSPACES_COMMAND, WorkspaceRegistry } from './workspace/registry';
import {
  registerWorkspaceLifecycle,
  type WorkspaceLifecycleHandle
} from './workspace/lifecycleController';
import type { LifecycleState } from './workspace/lifecycle';
import { VscodeDiffEditor } from './diff/diffEditor';
import {
  registerContextInspector,
  type ContextInspectorProvider
} from './views/contextInspectorView';
import { buildContextInspector } from './views/contextInspector';
import { registerKanban, type KanbanProvider, KANBAN_OPEN_COMMAND } from './views/kanbanView';
import { groupKanbanCards, parseKanbanCard, KANBAN_COLUMNS } from './views/kanban';
import {
  cloneKanbanRepository,
  detectKanbanPlugin,
  DEFAULT_INSTALL_TIMEOUT_MS,
  installKanbanPlugin,
  KANBAN_PLUGIN_NAME,
  resolveKanbanInstallPlan,
  verifyKanbanPackageJson
} from './views/kanbanPlugin';
import { runCardAction } from './kanban/actions';
import { selectCardFile } from './kanban/lookup';
import { dispatchNotices } from './kanban/dispatcher';
import { createDispatcherLoop } from './kanban/dispatcherLoop';
import type { KanbanCard } from './views/kanban';
import { isKanbanBoardAvailable } from './views/kanbanAvailability';
import type { BoardDataDto } from './views/chatHtml';
import {
  focusDsh,
  moveDshToRight,
  showLayoutHint,
  type LayoutPorts
} from './views/layout';
import { createVscodeTerminalSession } from './terminal/vscodeTerminal';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { collectWorkspaceDiagnostics } from './diagnostics/vscodeDiagnostics';
import type { ContextPack } from './context/contextLoader';
import type { DshWorkspaceRuntime } from './workspace/dshRuntime';
import type { ExtensionMessage } from './views/chatHtml';
import {
  checkRemoteRuntime,
  remoteKind,
  translateWorkspacePath
} from './workspace/remote';
import { resolveWorkspace, type ResolvedWorkspace } from './workspace/resolver';
import { detectEnvironment } from './onboarding/detect';
import { OnboardingController } from './onboarding/onboardingController';
import { discoverRuntime } from './runtime/discovery';
import { bundledRuntimeCommand, installBundledRuntime, PINNED_DSH_VERSION } from './runtime/bundle';
import {
  appKnowsWorkspace,
  detectDshApp,
  resolveWorkspaceSync,
  syncDiagnostics,
  syncStateChanged,
  syncStateLabel,
  workspaceStoragePath,
  type WorkspaceSyncSnapshot
} from './workspace/sync';
import { applySyncStatus } from './workspace/syncStatus';
import {
  AcpRuntime,
  buildSpawnPlan,
  isEnvNodeScript,
  type RuntimeProgress,
  type RuntimeState
} from './runtime/acpRuntime';
import { deliverToSession } from './kanban/delivery';

/**
 * Идентификаторы команд расширения. Совпадают с `contributes.commands`
 * в `extension/package.json`; список из §10 спецификации.
 */
export const COMMAND_IDS = {
  newSession: 'dsh.newSession',
  switchWorkspace: 'dsh.switchWorkspace',
  reloadContext: 'dsh.reloadContext',
  openTaskBoard: 'dsh.openTaskBoard',
  stopAgent: 'dsh.stopAgent',
  showContextInspector: 'dsh.showContextInspector',
  reportDiagnostics: 'dsh.reportDiagnostics',
  resumeLastSession: 'dsh.resumeLastSession',
  openSettings: 'dsh.openSettings',
  choosePrimaryWorkspace: 'dsh.choosePrimaryWorkspace',
  openRight: 'dsh.openRight',
  openChat: 'dsh.openChat',
  openBoard: 'dsh.kanban.openBoard',
  showBoard: 'dsh.showBoard',
  openSessionsPanel: 'dsh.sessions.openPanel',
  setupRuntime: 'dsh.setupRuntime',
  syncDiagnostics: 'dsh.sync.diagnostics',
  installRuntime: 'dsh.installRuntime'
} as const;

export type CommandId = (typeof COMMAND_IDS)[keyof typeof COMMAND_IDS];

const COMMAND_TITLES: Readonly<Record<CommandId, string>> = {
  [COMMAND_IDS.newSession]: 'DSH: New Session',
  [COMMAND_IDS.switchWorkspace]: 'DSH: Switch Workspace',
  [COMMAND_IDS.reloadContext]: 'DSH: Reload Context',
  [COMMAND_IDS.openTaskBoard]: 'DSH: Open Task Board',
  [COMMAND_IDS.stopAgent]: 'DSH: Stop Agent',
  [COMMAND_IDS.showContextInspector]: 'DSH: Show Context Inspector',
  [COMMAND_IDS.reportDiagnostics]: 'DSH: Report Diagnostics',
  [COMMAND_IDS.resumeLastSession]: 'DSH: Resume Last Session',
  [COMMAND_IDS.openSettings]: 'DSH: Open Settings',
  [COMMAND_IDS.choosePrimaryWorkspace]: 'DSH: Choose Primary Workspace',
  [COMMAND_IDS.openRight]: 'DSH: Открыть справа',
  [COMMAND_IDS.openChat]: 'DSH: Open Chat',
  [COMMAND_IDS.openBoard]: 'DSH: Открыть Kanban-доску',
  [COMMAND_IDS.showBoard]: 'DSH: Показать доску',
  [COMMAND_IDS.openSessionsPanel]: 'DSH: Open Sessions Panel',
  [COMMAND_IDS.setupRuntime]: 'DSH: Setup Runtime',
  [COMMAND_IDS.syncDiagnostics]: 'DSH: Sync Diagnostics',
  [COMMAND_IDS.installRuntime]: 'DSH: Install Runtime'
};

let statusBarItem: vscode.StatusBarItem | undefined;
let syncStatusItem: vscode.StatusBarItem | undefined;
let syncInterval: NodeJS.Timeout | undefined;
let sessionsViewHandle:
  | (vscode.Disposable & { setSyncState?: ((state: string) => void) | undefined })
  | undefined;
let lastSyncState: WorkspaceSyncSnapshot['state'] | undefined;
let lastSyncSnapshot: WorkspaceSyncSnapshot | undefined;
let workspaceLifecycle: WorkspaceLifecycleHandle | undefined;
let lastContextPack: unknown;
let remoteWarningShown = false;
let activeWorkspace: ResolvedWorkspace | null = null;
let activeRuntime: DshWorkspaceRuntime | undefined;
let contextInspector: ContextInspectorProvider | undefined;
let chatViewProvider: ChatViewProvider | undefined;
let extensionContext: vscode.ExtensionContext | undefined;
let bundledRuntimePath: string | undefined;
const sessionStore = new SessionStore();
const liveMirrors = new Map<string, { log: LiveSessionLog; text: string }>();
let chatEditor: ChatEditorController | undefined;
let globalStorageRuntimePath: string | undefined;
let onboardingMemento: vscode.Memento | undefined;
let kanbanProvider: KanbanProvider | undefined;
/** Куда клонировать плагин (#042): globalStorageUri/plugins. */
let kanbanPluginsDirectory: string | undefined;
/** Баннер плагина скрыт пользователем навсегда (workspaceState, #042). */
let kanbanBannerHidden = false;

/**
 * DSH-рантайм воркспейса (#021). Создаётся при активации (без спавна) и
 * отдаётся #011 для проводки в lifecycle/SessionManager.
 */
let dshRuntime: AcpRuntime | undefined;

/** Экземпляр рантайма для потребителей (#011) и тестов активации. */
export function getDshRuntime(): AcpRuntime | undefined {
  return dshRuntime;
}

/** Последнее состояние ACP-рантайма (#039): failed не перетирается lifecycle. */
let lastRuntimeState: RuntimeState | undefined;
/** Диалог ошибки запуска показываем один раз на падение, а не на каждый переход. */
let runtimeFailureShown = false;

/**
 * Менеджер сессий появляется после подключения моста DSH и воркспейса (#011).
 * До этого команды сессий честно сообщают, что мост не подключён.
 */
let sessionManager: SessionManager | null = null;
let sessionMirrorSubscription: { dispose(): void } | undefined;

/** Подключить менеджер сессий (вызывает #011 после старта моста). */
export function setSessionManager(manager: SessionManager | null): void {
  sessionManager = manager;
  sessionMirrorSubscription?.dispose();
  sessionMirrorSubscription = undefined;
  if (manager !== null) {
    // Переключение активной сессии: новый live-tailer для чат-зеркала.
    sessionMirrorSubscription = manager.on('sessionChanged', () => {
      void startLiveMirrorForActiveSession();
    });
  }
  // Панель Sessions подписывается на события только что появившегося менеджера.
  notifySessionsManagerChanged();
  // Панель чата могла восстановиться до менеджера — повторяем resume.
  void chatEditor?.retryRestore();
}

/** Контроллер формы New Session (#023); создаётся вместе с панелью. */
let newSessionController: NewSessionController | null = null;

/** Команда отката последней правки DiffService (#010). */
export const REVERT_LAST_EDIT_COMMAND = 'dsh.revertLastEdit';

/**
 * Контроллер правок появляется вместе с воркспейсом (#011). До этого команда
 * отката честно сообщает, что откатывать нечего.
 */
let diffController: DiffController | null = null;

/** Подключить контроллер правок (вызывает #011 после выбора воркспейса). */
export function setDiffController(controller: DiffController | null): void {
  diffController = controller;
}

/** Команды, которые обслуживает SessionManager (не заглушки). */
const SESSION_COMMANDS = new Set<string>([
  COMMAND_IDS.newSession,
  COMMAND_IDS.resumeLastSession,
  COMMAND_IDS.stopAgent
]);

/**
 * Активация расширения: статус-бар воркспейса и команды-заглушки.
 *
 * Воркспейс здесь определяется по первой открытой папке — полноценный
 * `WorkspaceResolver` (realpath, git remote, multi-root) появится в задаче #002.
 */
export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('DSH');
  const log = outputChannel;
  const storageRoot =
    context.globalStorageUri?.fsPath ??
    path.join(process.env['HOME'] ?? process.env['USERPROFILE'] ?? '', '.dsh-vscode');
  kanbanPluginsDirectory = path.join(storageRoot, 'plugins');
  extensionContext = context;
  bundledRuntimePath = bundledRuntimeCommand(storageRoot);
  kanbanBannerHidden =
    context.workspaceState?.get<boolean>('dsh.kanban.pluginBannerHidden') === true;
  context.subscriptions.push(log);
  globalStorageRuntimePath = context.globalStorageUri?.fsPath;
  onboardingMemento = context.globalState;
  log.appendLine(
    `DSH for VS Code активирован: protocol ${PROTOCOL_VERSION}, workspace ${workspaceName()}`
  );

  statusBarItem = vscode.window.createStatusBarItem(
    'dsh.status',
    vscode.StatusBarAlignment.Left,
    100
  );
  statusBarItem.name = 'DSH';
  statusBarItem.tooltip = 'DSH for VS Code';
  statusBarItem.command = COMMAND_IDS.newSession;
  context.subscriptions.push(statusBarItem);
  syncStatusItem = vscode.window.createStatusBarItem(
    'dsh.sync',
    vscode.StatusBarAlignment.Left,
    99
  );
  syncStatusItem.name = 'DSH Sync';
  syncStatusItem.command = COMMAND_IDS.syncDiagnostics;
  context.subscriptions.push(syncStatusItem);
  updateStatusBar();

  for (const command of Object.values(COMMAND_IDS)) {
    if (SESSION_COMMANDS.has(command)) {
      continue;
    }
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () => runCommand(command))
    );
  }

  const sessionCommands = createSessionCommands({
    getManager: () => sessionManager,
    ui: {
      notify: (message) => vscode.window.showInformationMessage(message)
    }
  });
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_IDS.newSession, () => {
      // Без менеджера сессий форма бессмысленна: прежнее понятное сообщение.
      if (sessionManager === null || newSessionController === null) {
        return sessionCommands.newSession();
      }
      return newSessionController.open();
    }),
    vscode.commands.registerCommand(COMMAND_IDS.resumeLastSession, () =>
      sessionCommands.resumeLast()
    ),
    vscode.commands.registerCommand(COMMAND_IDS.stopAgent, () => sessionCommands.stopAgent())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(REVERT_LAST_EDIT_COMMAND, async () => {
      if (diffController === null) {
        await vscode.window.showInformationMessage(
          'DSH: Revert Last Edit — откатывать нечего (нет активного воркспейса).'
        );
        return;
      }
      await diffController.revertLastEdit();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(PRUNE_WORKSPACES_COMMAND, () => pruneWorkspaces())
  );

  const postForm = (type: 'newSessionOpen' | 'newSessionUpdate', form: NewSessionForm): void => {
    void chatView.postMessage({ type, form });
  };
  newSessionController = new NewSessionController({
    // Пресеты рантайма появятся вместе с #021; описание не задаём, чтобы
    // WebView показал локализованный fallback, а не русский текст в en-UI.
    getPresets: async () => {
      // Роли регистрируются в профиле DSH (~/.dsh/.agent-presets/<role>).
      const home = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
      const presets: { id: string; title: string }[] = [
        { id: 'standard', title: 'standard' }
      ];
      try {
        const entries = await readdir(path.join(home, '.dsh', '.agent-presets'), {
          withFileTypes: true
        });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            presets.push({ id: entry.name, title: entry.name });
          }
        }
      } catch {
        // профиль без ролей — только standard
      }
      return presets;
    },
    getModels: async () => {
      const configuration = vscode.workspace.getConfiguration('dsh');
      const configured = configuration.get<string[]>('models');
      // #041: рантайм отдаёт свой список моделей (ACP configOptions) — он
      // главнее статичной настройки; дефолт остаётся первым и всегда валиден.
      const runtimeModels = activeRuntime?.availableModels ?? [];
      const models = [
        configuration.get<string>('defaultModel') ?? 'deepseek-chat',
        ...runtimeModels,
        ...(Array.isArray(configured) ? configured : [])
      ];
      return [...new Set(models.filter((model) => typeof model === 'string' && model !== ''))];
    },
    create: async (options) => {
      const manager = sessionManager;
      if (manager === null) {
        throw new Error('менеджер сессий не подключён: откройте воркспейс');
      }
      const snapshot = await manager.create({
        title: options.title,
        model: options.model,
        preset: options.preset,
        sandbox: options.sandbox,
        approval: options.approval
      });
      return { sessionId: snapshot.sessionId ?? '' };
    },
    getSettings: () => {
      const configuration = vscode.workspace.getConfiguration('dsh');
      return {
        defaultModel: configuration.get<string>('defaultModel'),
        sandboxMode: configuration.get<string>('sandboxMode'),
        approvalPolicy: configuration.get<string>('approvalPolicy')
      };
    },
    getRemembered: () =>
      context.globalState.get<RememberedNewSession>(REMEMBERED_KEY, {}) ?? {},
    remember: async (values) => {
      await context.globalState.update(REMEMBERED_KEY, values);
    },
    view: {
      open: (form) => {
        void vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
        postForm('newSessionOpen', form);
      },
      update: (form) => {
        postForm('newSessionUpdate', form);
      },
      close: () => {
        void chatView.postMessage({ type: 'newSessionClose' });
      }
    },
    logger: (line) => {
      log.appendLine(line);
    },
    notifyCreated: (sessionId) => {
      void vscode.window.showInformationMessage(`DSH: сессия ${sessionId} создана.`);
      // Новая сессия сразу открывается в большом чате (#032).
      void chatEditor?.open(vscode.ViewColumn.Beside);
    }
  });

  const boardPorts = {
    refresh: async () => {
      await kanbanProvider?.refresh();
      await postKanbanBoard();
    },
    install: async () => {
      await installKanbanPluginFromBoard();
    },
    hidePlugin: async () => {
      kanbanBannerHidden = true;
      await context.workspaceState?.update('dsh.kanban.pluginBannerHidden', true);
      await postKanbanBoard();
    },
    openCard: async (filePath: string) => {
      await vscode.commands.executeCommand(KANBAN_OPEN_COMMAND, filePath);
    },
    create: async () => {
      await vscode.window.showInformationMessage(
        'Создайте доску: bin/task-new.sh "<название>" в корне git-репозитория.'
      );
    },
    close: () => {
      boardVisible = false;
    },
    action: async (id: string, action: 'promote' | 'backlog' | 'merge') => {
      await runKanbanAction(id, action);
    },
    newTask: async () => {
      const title = await vscode.window.showInputBox({
        prompt: 'Название новой задачи',
        placeHolder: 'Например: Панель сессий'
      });
      if (title !== undefined && title.trim() !== '') {
        await runKanbanAction(undefined, 'newTask', title.trim());
      }
    },
    openBranch: async (id: string, branch: string) => {
      // git.openBranch в VS Code 1.147 нет — честно показываем имя ветки.
      await vscode.window.showInformationMessage(
        `#${id}: ветка ${branch === '' ? 'не создана' : branch}`
      );
    },
    openDiff: async (filePath: string) => {
      try {
        await vscode.commands.executeCommand('git.openChange', vscode.Uri.file(filePath));
      } catch {
        await vscode.commands.executeCommand(KANBAN_OPEN_COMMAND, filePath);
      }
    }
  };

  const chatView = new ChatViewProvider({
    extensionUri: context.extensionUri,
    state: () => currentPanelState(),
    log: (line) => {
      log.appendLine(line);
    },
    newSession: {
      submit: async (values) => {
        await newSessionController?.submit(values as NewSessionValues);
      },
      cancel: () => {
        newSessionController?.cancel();
      }
    },
    sessions: {
      select: async (id) => {
        await sessionManager?.resume(id);
        updateStatusBar();
        await chatViewProvider?.postMessage({
          type: 'sessionsOpen',
          group: await buildSessionsGroup()
        });
      },
      action: async (_id, action) => {
        if (action === 'stop') {
          await sessionManager?.pause();
        } else if (action === 'rename') {
          await vscode.window.showInformationMessage(
            'DSH: переименование сессии появится вместе с методом рантайма.'
          );
        } else {
          await vscode.window.showInformationMessage(
            'DSH: удаление сессии недоступно в ACP-рантайме.'
          );
        }
        await chatViewProvider?.postMessage({
          type: 'sessionsOpen',
          group: await buildSessionsGroup()
        });
      },
      refresh: async () => {
        await chatViewProvider?.postMessage({
          type: 'sessionsOpen',
          group: await buildSessionsGroup()
        });
      },
      close: () => undefined
    },
    onViewDisposed: () => {
      boardVisible = false;
    },
    onShowBoard: () => runCommand(COMMAND_IDS.showBoard),
    onPanelTab: (tab) => {
      void context.globalState?.update(chatTabKey(), tab);
      chatEditor?.setActiveTab(tab);
    },
    board: boardPorts,
    settings: {
      apply: async (values) => {
        const result = await applySettings(values);
        await vscode.window.showInformationMessage(
          result.errors.length === 0
            ? `DSH: настройки применены (${String(result.applied)}).`
            : `DSH: настройки не применены — неверные значения: ${result.errors.join(', ')}.`
        );
      }
    }
  });
  chatViewProvider = chatView;
  chatEditor = new ChatEditorController({
    extensionUri: context.extensionUri,
    state: () => currentPanelState(),
    getActiveTab: () => (context.globalState?.get<string>(chatTabKey()) === 'board' ? 'board' : 'chat'),
    setActiveTab: (tab) => {
      void context.globalState?.update(chatTabKey(), tab);
    },
    restoreSession: async (sessionId) => {
      if (sessionManager === null) {
        throw new Error('менеджер сессий ещё не подключён');
      }
      await sessionManager.resume(sessionId);
    },
    onBoardRequested: async () => {
      if (!(await hasKanbanBoard())) {
        return;
      }
      boardVisible = true;
      await kanbanProvider?.refresh();
      await postKanbanBoard();
    },
    isBoardAvailable: () => hasKanbanBoard(),
    board: boardPorts,
    log: (line) => log.appendLine(line),
    echo: (text, locale) =>
      locale === 'ru' ? `Эхо: ${text}` : `Echo: ${text}`
  });
  context.subscriptions.push(chatEditor);
  if (typeof vscode.window.registerWebviewPanelSerializer === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(CHAT_EDITOR_VIEW_TYPE, {
        deserializeWebviewPanel: async (panel: vscode.WebviewPanel, state: unknown) => {
          await chatEditor?.restore(panel, state);
        }
      })
    );
  }
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chatView, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  context.subscriptions.push({ dispose: () => chatView.dispose() });

  // Kanban-панель (#014): read-only карточки из .kanban/tasks.
  kanbanProvider = registerKanban(context, {
    log: (line) => log.appendLine(line),
    onColumns: () => {
      if (boardVisible && lastBoardData !== undefined) {
        void postKanbanBoard();
      }
      void requestKanbanDispatch.request();
    }
  });

  // Инспектор контекста (#013): реальные правила/скилы/конфликты.
  contextInspector = registerContextInspector(context, {
    log: (line) => log.appendLine(line)
  });

  // Lifecycle воркспейса (#011): смена папки переключает контекст и сессии с
  // grace period; компоненты активного рантайма подключаются к панели/командам.
  const applyRuntimeHandle = (handle: { runtime: DshWorkspaceRuntime } | null): void => {
    if (handle === null) {
      chatView.setChat(undefined);
      chatView.setApprovals(undefined);
      chatView.setChatSession(undefined);
      chatEditor?.setPorts({});
      setSessionManager(null);
      setDiffController(null);
      lastContextPack = undefined;
      // Ссылка на активный рантайм очищается, но сам AcpRuntime живёт в grace:
      // dispose делает lifecycle.
      dshRuntime = undefined;
      activeRuntime = undefined;
      lastRuntimeState = undefined;
      runtimeFailureShown = false;
      contextInspector?.setPack(null);
      return;
    }
    const runtime = handle.runtime;
    // Статус/версии #021 — от активного lifecycle-рантайма; старый не
    // закрываем — его держит grace period lifecycle.
    dshRuntime = runtime.acpRuntime;
  void startLiveMirrorForActiveSession();
    activeRuntime = runtime;
    contextInspector?.setPack((runtime.contextPack ?? null) as ContextPack | null);
    updateStatusBarRuntime(runtime.acpRuntime.state);
    maybeWarnRemoteRuntime();
    chatView.setChat(runtime.chat);
    setSessionManager(runtime.sessions);
    chatEditor?.setPorts({
      chat: runtime.chat,
      approvals: {
        resolve: (id, decision) => runtime.approvals.resolve(id, decision),
        showDiff: (id) => runtime.approvals.showDiff(id)
      },
      chatSession: {
        draftChanged: (text) => runtime.chat.setDraft(text),
        openNewSession: () => runtime.chat.requestNewSession(),
        retryChat: () => runtime.chat.retry()
      }
    });
    chatView.setApprovals({
      resolve: (id, decision) => runtime.approvals.resolve(id, decision),
      showDiff: (id) => runtime.approvals.showDiff(id)
    });
    chatView.setChatSession({
      draftChanged: (text) => runtime.chat.setDraft(text),
      openNewSession: () => runtime.chat.requestNewSession(),
      retryChat: () => runtime.chat.retry()
    });
    setDiffController(runtime.diff ?? null);
    lastContextPack = runtime.contextPack;
    log.appendLine(`воркспейс ${runtime.workspaceId}: рантайм подключён (${runtime.state})`);
    // Карточки могли ждать роль до появления ACP-рантайма — объявляем их сейчас.
    void kanbanProvider
      ?.refresh()
      .then(() => requestKanbanDispatch.request())
      .catch(() => undefined);
    const openMode = vscode.workspace
      .getConfiguration('dsh')
      .get<ChatEditorOpenMode>('chat.editorOpen', 'onSessionSelect');
    if (shouldOpenEditorPanel(openMode, 'activate')) {
      void chatEditor?.open(vscode.ViewColumn.Beside, { preserveFocus: true });
    }
  };

  workspaceLifecycle = registerWorkspaceLifecycle({
    context,
    ...(bundledRuntimePath === undefined ? {} : { bundledRuntimePath }),
    log: (line) => {
      log.appendLine(line);
    },
    createTerminalSession: createVscodeTerminalSession,
    collectDiagnostics: () => collectWorkspaceDiagnostics(),
    onStatus: (state) => updateStatusBar(state),
    panelState: () => currentPanelState(),
    onRuntimeState: (state, runtime) => {
      updateStatusBarRuntime(state);
      void refreshWorkspaceSync();
      maybeWarnRemoteRuntime();
      if (state === 'failed') {
        void showRuntimeFailure(runtime).catch((error: unknown) => {
          outputChannel?.appendLine(
            `DSH: не удалось показать ошибку рантайма: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      } else if (state === 'running') {
        runtimeFailureShown = false;
      }
    },
    onRuntimeProgress: (progress) => updateStatusBarProgress(progress),
    postMessage: async (message) => {
      const outgoing = message as ExtensionMessage;
      await chatView.postMessage(outgoing);
      await chatEditor?.post(outgoing);
    },
    createDiffEditor: () => new VscodeDiffEditor(context),
    onRuntimeChange: (handle) => applyRuntimeHandle(handle)
  });
  context.subscriptions.push(workspaceLifecycle);

  // Панель Sessions (#022): список сессий воркспейса поверх SessionManager.
  sessionsViewHandle = registerSessionsView(context, {
      getManager: () => sessionManager,
      log: (line) => {
        log.appendLine(line);
      },
      getStoredSessions: async () => {
        const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
        if (workspacePath === undefined) {
          return [];
        }
        const result = await sessionStore.list(workspacePath);
        for (const warning of result.warnings) {
          log.appendLine(`сессии: ${warning}`);
        }
        return result.sessions.map((session) => session.summary);
      },
      getSyncState: () => lastSyncSnapshot?.state,
      openTranscript: async (sessionId) => {
        const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
        if (workspacePath === undefined) {
          throw new Error('нет открытого воркспейса');
        }
        const transcript = await sessionStore.transcript(workspacePath, sessionId);
        if (transcript === null) {
          throw new Error('история сессии не найдена');
        }
        const text = transcript.messages
          .map((message) => `${message.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${message.text}`)
          .join('\n\n');
        await openSessionHistory(sessionId, text);
        await startLiveMirror(sessionId, text);
      },
      onSessionSelected: async () => {
        const mode = vscode.workspace
          .getConfiguration('dsh')
          .get<ChatEditorOpenMode>('chat.editorOpen', 'onSessionSelect');
        if (shouldOpenEditorPanel(mode, 'sessionSelect')) {
          await chatEditor?.open(vscode.ViewColumn.Beside);
        }
      }
  });
  context.subscriptions.push(sessionsViewHandle);



  void refreshWorkspaceIdentity();
  void runOnboarding();
  const stopSessionStoreWatch = sessionStore.watch(
    () => {
      notifyStoredSessionsChanged();
      void refreshWorkspaceSync();
      void pollLiveMirrors();
    },
    300,
    vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath
  );
  context.subscriptions.push({ dispose: stopSessionStoreWatch });
  void refreshWorkspaceSync();
  syncInterval = setInterval(() => {
    void refreshWorkspaceSync();
  }, 10_000);
  syncInterval.unref?.();

  void showLayoutHint(layoutPorts(), {
    get: (key) => context.globalState?.get<boolean>(key),
    set: async (key, value) => {
      await context.globalState?.update(key, value);
    }
  });
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      // До перерезолва показываем имя из новых папок, не старое.
      activeWorkspace = null;
      updateStatusBar();
      void refreshWorkspaceIdentity();
      void runOnboarding();
      log.appendLine(`воркспейс сменился: ${workspaceName()}`);
    })
  );
}

export async function deactivate(): Promise<void> {
  // Рантаймы закрывает lifecycle.disposeAsync (teardownAll).
  dshRuntime = undefined;
  liveMirrors.clear();
  sessionMirrorSubscription?.dispose();
  sessionMirrorSubscription = undefined;
  await workspaceLifecycle?.disposeAsync();
  workspaceLifecycle = undefined;
  statusBarItem?.dispose();
  statusBarItem = undefined;
  if (syncInterval !== undefined) {
    clearInterval(syncInterval);
    syncInterval = undefined;
  }
  syncStatusItem?.dispose();
  syncStatusItem = undefined;
}

/** Состояние панели чата для только что открытого WebView. */
function chatTabKey(): string {
  return `dsh.chat.panelTab:${vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ?? 'global'}`;
}

function currentPanelState(): Omit<ChatPanelStateDto, 'status'> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const defaultModel = configuration.get<string>('defaultModel') ?? 'deepseek-chat';
  // #041: шапка показывает модель активной сессии; дефолт настроек — только
  // fallback, когда рантайм модель не сообщил (этот случай логирует #041).
  const sessionModel = activeRuntime?.sessions.state.model ?? null;
  return {
    workspaceName: workspaceName(),
    model: sessionModel ?? defaultModel,
    sandboxMode: configuration.get<string>('sandboxMode') ?? 'workspace-write',
    locale: detectLocale()
  };
}

/** Язык интерфейса панели: ru, если интерфейс VS Code русский, иначе en. */
function detectLocale(): 'ru' | 'en' {
  const language = typeof vscode.env === 'object' && vscode.env !== undefined ? vscode.env.language : '';
  return typeof language === 'string' && language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

/** Имя открытой папки (или имя workspace) для статус-бара. */
/** Primary multi-root: настройка `dsh.primaryWorkspace`, иначе первая папка. */
export function primaryWorkspaceName(): string | undefined {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    return undefined;
  }
  const configured = vscode.workspace.getConfiguration('dsh').get<string>('primaryWorkspace');
  return folders.find((folder) => folder.name === configured)?.name ?? folders[0]?.name;
}

const SETTINGS_KEYS = {
  executablePath: 'string',
  profile: 'string',
  defaultModel: 'string',
  models: 'array',
  sandboxMode: ['read-only', 'workspace-write', 'danger-full-access'],
  approvalPolicy: ['ask', 'auto', 'never'],
  'workspace.graceMinutes': 'number',
  'context.maxBytes': 'number',
  primaryWorkspace: 'string'
} as const;

/** Текущие значения dsh.* для экрана настроек (#013). */
function currentSettings(): Record<string, unknown> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  return Object.fromEntries(
    Object.keys(SETTINGS_KEYS).map((key) => [key, configuration.get<unknown>(key)])
  );
}

/** Валидация и применение настроек из WebView (без рестарта). */
async function applySettings(
  values: Readonly<Record<string, unknown>>
): Promise<{ applied: number; errors: readonly string[] }> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const errors: string[] = [];
  let applied = 0;
  for (const [key, expected] of Object.entries(SETTINGS_KEYS)) {
    if (!(key in values)) {
      continue;
    }
    const value = values[key];
    const valid = Array.isArray(expected)
      ? typeof value === 'string' && expected.includes(value)
      : expected === 'array'
        ? Array.isArray(value) && value.every((item) => typeof item === 'string')
        : expected === 'number'
          ? typeof value === 'number' && Number.isFinite(value) && value >= 0
          : typeof value === 'string';
    if (!valid) {
      errors.push(key);
      continue;
    }
    await configuration.update(key, value, vscode.ConfigurationTarget.Workspace);
    applied += 1;
  }
  return { applied, errors };
}

function workspaceName(): string {
  return (
    activeWorkspace?.primary.name ??
    primaryWorkspaceName() ??
    vscode.workspace.name ??
    'no workspace'
  );
}

/**
 * Перерезолвить воркспейс: primary из настройки, WSL-пути и remote-kind
 * (#012). Используется активацией, сменой папок и командой выбора primary.
 */
async function refreshWorkspaceIdentity(): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const remoteName = vscode.env?.remoteName;
  const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => ({
    uri: {
      fsPath: translateWorkspacePath(folder.uri?.fsPath ?? '', {
        remoteName,
        platform: process.platform
      })
    },
    name: folder.name,
    index: folder.index
  })).filter((folder) => folder.uri.fsPath !== '');
  activeWorkspace = await resolveWorkspace(folders, {
    remoteName,
    ...(vscode.workspace.workspaceFile === undefined
      ? {}
      : { workspaceFile: vscode.workspace.workspaceFile.fsPath }),
    primaryFolder: translateWorkspacePath(
      configuration.get<string>('primaryWorkspace') ?? '',
      { remoteName, platform: process.platform }
    )
  });
  if (activeWorkspace !== null) {
    outputChannel?.appendLine(
      `воркспейс ${activeWorkspace.id}: primary ${activeWorkspace.primary.name}` +
        ` (${String(activeWorkspace.folders.length)} папок, remote ${activeWorkspace.remote})`
    );
  }
  updateStatusBar();
  await checkRemoteAvailability(remoteName);
}

/** Проверка наличия dsh на хосте: missing → инструкция, не падение. */
async function checkRemoteAvailability(remoteName: string | undefined): Promise<void> {
  const kind = remoteKind(remoteName);
  if (kind === 'local' || remoteWarningShown) {
    return;
  }
  const configuration = vscode.workspace.getConfiguration('dsh');
  const discovery = await discoverRuntime({
    ...(bundledRuntimePath === undefined ? {} : { bundledPath: bundledRuntimePath }),
    homeDirectory: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
    ...(configuration.get<string>('executablePath') === undefined
      ? {}
      : { executablePath: configuration.get<string>('executablePath') })
  });
  if (discovery.status === 'missing') {
    remoteWarningShown = true;
    await vscode.window.showWarningMessage(discovery.instructions);
  }
}

/** Подпись состояния lifecycle для статус-бара. */
const LIFECYCLE_LABELS: Readonly<Record<LifecycleState, string>> = {
  resolving: 'resolving',
  'loading-context': 'loading context',
  ready: 'ready',
  paused: 'paused',
  teardown: 'idle'
};

function updateStatusBar(state?: LifecycleState): void {
  if (statusBarItem === undefined) {
    return;
  }
  // Ошибку запуска рантайма (#039) не перетираем переходом lifecycle в
  // paused/teardown: пользователь должен видеть, что именно сломалось.
  if (
    lastRuntimeState === 'failed' &&
    (state === 'paused' || state === 'teardown' || state === undefined)
  ) {
    return;
  }
  const label = state === undefined ? 'idle' : LIFECYCLE_LABELS[state];
  statusBarItem.text = `DSH · ${workspaceName()} · ${label}`;
  statusBarItem.show();
}

/**
 * Статус-бар из состояния DSH-рантайма (#021): после реального старта
 * показывает версии dsh/ACP (критерий «версия … в статусе»).
 */
function updateStatusBarRuntime(state: RuntimeState): void {
  if (statusBarItem === undefined) {
    return;
  }
  lastRuntimeState = state;
  if (state === 'running') {
    const version = dshRuntime?.version ?? {};
    const parts = ['ready'];
    if (version.dsh !== undefined) {
      parts.push(`dsh ${version.dsh}`);
    }
    if (version.acp !== undefined) {
      parts.push(`ACP ${version.acp}`);
    }
    statusBarItem.text = `DSH · ${workspaceName()} · ${parts.join(' · ')}`;
    statusBarItem.tooltip = 'DSH for VS Code';
  } else if (state === 'failed') {
    const diagnostics = dshRuntime?.diagnostics;
    statusBarItem.text = `DSH · ${workspaceName()} · failed`;
    statusBarItem.tooltip =
      diagnostics?.message === undefined
        ? 'DSH-рантайм не запустился (откройте лог DSH)'
        : `DSH: ${diagnostics.message}`;
  } else {
    statusBarItem.text = `DSH · ${workspaceName()} · ${state}`;
  }
  statusBarItem.show();
}

/** Прогресс запуска (#039): «запуск рантайма…», «initialize N с из M». */
function updateStatusBarProgress(progress: RuntimeProgress): void {
  if (statusBarItem === undefined || progress.phase === 'ready') {
    return;
  }
  statusBarItem.text = `DSH · ${workspaceName()} · ${progress.message}`;
  statusBarItem.tooltip = `DSH: ${progress.message}`;
  statusBarItem.show();
}

/**
 * Понятная ошибка запуска (#039) с действиями: «Повторить», «Открыть лог»,
 * «Указать путь». stderr и окружение уже в diagnostics/message рантайма.
 */
async function showRuntimeFailure(runtime?: DshWorkspaceRuntime): Promise<void> {
  if (runtimeFailureShown) {
    return;
  }
  runtimeFailureShown = true;
  const diagnostics = runtime?.acpRuntime.diagnostics ?? dshRuntime?.diagnostics;
  const message = diagnostics?.message ?? 'DSH-рантайм не запустился';
  if (statusBarItem !== undefined) {
    statusBarItem.tooltip = `DSH: ${message}`;
  }
  outputChannel?.appendLine(`DSH: ${message}`);
  if (diagnostics?.stderrTail !== undefined && diagnostics.stderrTail.length > 0) {
    outputChannel?.appendLine(`DSH stderr:\n${diagnostics.stderrTail.join('\n')}`);
  }
  outputChannel?.appendLine(
    `DSH: cwd=${diagnostics?.cwd ?? '?'}; PATH=${diagnostics?.envPath ?? '?'}; initializeTimeoutMs=${String(diagnostics?.initializeTimeoutMs ?? '?')}`
  );
  const choice = await vscode.window.showErrorMessage(
    `DSH: ${message}`,
    'Повторить',
    'Открыть лог',
    'Указать путь'
  );
  if (choice === 'Повторить') {
    runtimeFailureShown = false;
    try {
      await workspaceLifecycle?.retry();
    } catch (error) {
      outputChannel?.appendLine(
        `DSH: повторный запуск не удался: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  } else if (choice === 'Открыть лог') {
    outputChannel?.show(true);
  } else if (choice === 'Указать путь') {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'dsh.executablePath');
  }
}

/** Remote-версия #012: missing/old → инструкция вместо падения. */
function maybeWarnRemoteRuntime(): void {
  if (remoteWarningShown || dshRuntime === undefined) {
    return;
  }
  if (remoteKind(vscode.env?.remoteName) === 'local') {
    return;
  }
  const status = checkRemoteRuntime({
    remoteName: vscode.env?.remoteName,
    version: dshRuntime.version.dsh
  });
  if (status.kind !== 'ok') {
    remoteWarningShown = true;
    void vscode.window.showWarningMessage?.(status.instructions);
  }
}

function layoutPorts(): LayoutPorts {
  return {
    executeCommand: (command, ...args) =>
      vscode.commands.executeCommand(command, ...args) as Promise<unknown>,
    showInformationMessage: (message, ...actions) =>
      vscode.window.showInformationMessage(message, ...actions),
    log: (line) => outputChannel?.appendLine(line)
  };
}

let lastBoardData: BoardDataDto | undefined;

async function kanbanRepoRoot(): Promise<string> {
  return vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ?? process.cwd();
}

async function kanbanCard(
  cardId: string
): Promise<{ card: KanbanCard; root: string; workspaceRoot: string } | null> {
  // Сырые файлы, а не слитая модель: mergeKanbanCards уже потерял бы дубли id.
  const findFiles = (vscode.workspace as { findFiles?: unknown }).findFiles;
  if (typeof findFiles !== 'function') {
    return null;
  }
  const files = await vscode.workspace.findFiles('**/.kanban/tasks/*.md');
  const matches = files
    .filter((uri) => path.basename(uri.fsPath, '.md') === cardId)
    .map((uri) => uri.fsPath);
  const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map(
    (folder) => folder.uri.fsPath
  );
  const selected = selectCardFile(matches, workspaceRoots, cardId);
  if (selected === null) {
    // Нет карточки или id в разных workspace-корнях — не угадываем.
    return null;
  }
  const raw = await readFile(selected.filePath, 'utf8');
  const card = parseKanbanCard(raw, selected.filePath);
  return { card, root: selected.cardRoot, workspaceRoot: selected.workspaceRoot };
}

async function kanbanOwner(_cardId: string, card: KanbanCard, repoRoot: string): Promise<string | undefined> {
  if (card.owner !== '') {
    return card.owner;
  }
  try {
    const raw = await readFile(path.join(repoRoot, '.kanban', '.watcher-roles.json'), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed['worker'] === 'string') {
      return parsed['worker'];
    }
  } catch {
    // нет карты ролей
  }
  try {
    const raw = await readFile(path.join(repoRoot, '.kanban', '.workers.json'), 'utf8');
    const workers = JSON.parse(raw) as unknown;
    if (Array.isArray(workers) && typeof workers[0] === 'string') {
      return workers[0];
    }
  } catch {
    // пул не задан
  }
  return undefined;
}

async function runKanbanAction(
  id: string | undefined,
  action: 'promote' | 'backlog' | 'merge' | 'newTask',
  title?: string
): Promise<void> {
  const located = id === undefined ? null : await kanbanCard(id);
  const boardRoot =
    located?.workspaceRoot ??
    vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ??
    (await kanbanRepoRoot());
  const repoRoot = located?.root ?? boardRoot;
  // task-commit.sh запускается только из основного чекаута, а карточка ready
  // живёт в worktrees/<id> — для merge берём корень доски.
  const commandRoot = action === 'merge' ? boardRoot : repoRoot;
  if (id !== undefined && located === null) {
    await vscode.window.showErrorMessage(
      `Kanban: карточка #${id} не найдена однозначно (нет карточки или одинаковый id в нескольких корнях).`
    );
    return;
  }
  const owner =
    action === 'promote' && id !== undefined && located !== null
      ? await kanbanOwner(id, located.card, boardRoot)
      : undefined;
  const result = await runCardAction(
    {
      repoRoot: commandRoot,
      execScript: async (script, args) => {
        const { stdout, stderr } = await promisify(execFile)(
          path.join(commandRoot, script),
          [...args],
          { cwd: commandRoot, timeout: 120_000 }
        );
        return { code: 0, stdout, stderr };
      },
      confirm: async (message) => {
        const answer = await vscode.window.showWarningMessage(message, 'Да', 'Нет');
        return answer === 'Да';
      },
      showError: (message) => {
        void vscode.window.showErrorMessage(message);
      },
      log: (line) => outputChannel?.appendLine(line)
    },
    { action, ...(id === undefined ? {} : { cardId: id }), ...(title === undefined ? {} : { title }), ...(owner === undefined ? {} : { owner }) }
  );
  if (result.ok) {
    await vscode.window.showInformationMessage(`Kanban: ${result.message}`);
    await kanbanProvider?.refresh();
    await postKanbanBoard();
  }
}
let boardVisible = false;
let lastKanbanSnapshot: Map<string, KanbanCard> | undefined;
async function runFallbackDispatcher(): Promise<void> {
  const repoRoot = await kanbanRepoRoot();
  const profile = vscode.workspace.getConfiguration('dsh').get<string>('profile') ?? 'acp';
  const plugin = await detectKanbanPlugin({
    homeDirectory: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
    profile
  });
  if (plugin.installed) {
    // Плагин активен — его сторож рассылает наряды, дублей не делаем.
    lastKanbanSnapshot = undefined;
    return;
  }
  if (dshRuntime === undefined) {
    return;
  }
  const rolesPath = path.join(repoRoot, '.kanban', '.watcher-roles.json');
  let roles: { reviewer?: string; verifier?: string; dispatcher?: string } = {};
  try {
    const parsed = JSON.parse(await readFile(rolesPath, 'utf8')) as Record<string, unknown>;
    roles = {
      ...(typeof parsed['reviewer'] === 'string' ? { reviewer: parsed['reviewer'] } : {}),
      ...(typeof parsed['verifier'] === 'string' ? { verifier: parsed['verifier'] } : {}),
      ...(typeof parsed['dispatcher'] === 'string' ? { dispatcher: parsed['dispatcher'] } : {})
    };
  } catch {
    return;
  }
  const columns = kanbanProvider?.columns ?? [];
  const next = new Map<string, KanbanCard>();
  for (const card of columns.flatMap((column) => column.cards)) {
    next.set(card.id, card);
  }
  const statePath = path.join(repoRoot, '.kanban', '.watcher-state.json');
  const runtime = dshRuntime;
  try {
    const result = await dispatchNotices(lastKanbanSnapshot ?? new Map(), next, roles, {
      readState: async () => {
        try {
          return JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
        } catch {
          return {};
        }
      },
      writeState: async (state) => {
        await mkdir(path.dirname(statePath), { recursive: true });
        await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
      },
      deliver: async (notices) => {
        const delivered: string[] = [];
        for (const notice of notices) {
          try {
            try {
              await runtime.promptSession(notice.sessionId, notice.text);
            } catch {
              // Offline-fallback: живая сессия роли в другом процессе
              // недоступна (session.lock/UI), временный ACP-рантайм лишь
              // продолжает сохранённую сессию. Live-канал — плагин (#034).
              const configuration = vscode.workspace.getConfiguration('dsh');
              const delivery = await deliverToSession(
                () =>
                  new AcpRuntime({
                    workspacePath: repoRoot,
                    executablePath: configuration.get<string>('executablePath') ?? 'dsh',
                    profile: configuration.get<string>('profile') ?? 'acp',
                    homeDirectory: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
                    requestTimeoutMs: 30_000,
                    shutdownGraceMs: 1000
                  }),
                notice.sessionId,
                notice.text
              );
              if (!delivery.ok) {
                throw new Error(delivery.error ?? 'доставка не удалась');
              }
            }
            delivered.push(notice.key);
          } catch (error) {
            outputChannel?.appendLine(
              `dispatcher: наряд ${notice.key} не доставлен: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
        return delivered;
      },
      log: (line) => outputChannel?.appendLine(line)
    });
    if (result.delivered.length > 0) {
      outputChannel?.appendLine(`dispatcher: доставлено ${String(result.delivered.length)} наряда(ов)`);
    }
    if (result.failed.length > 0) {
      // Оставляем предыдущий снимок: следующий refresh повторит недоставленные
      // наряды, а доставленные погасит state.
      return;
    }
  } catch (error) {
    outputChannel?.appendLine(
      `dispatcher: ошибка — ${error instanceof Error ? error.message : String(error)}`
    );
  }
  lastKanbanSnapshot = next;
}

const requestKanbanDispatch = createDispatcherLoop(runFallbackDispatcher);

async function buildKanbanBoardData(): Promise<BoardDataDto> {
  const loaded = kanbanProvider?.columns ?? [];
  const grouped = groupKanbanCards(loaded.flatMap((column) => column.cards));
  const columns = KANBAN_COLUMNS.map((status) => {
    const match = grouped.find((column) => column.status === status);
    return { status, label: match?.label ?? status, cards: match?.cards ?? [] };
  });
  const configuration = vscode.workspace.getConfiguration('dsh');
  const profile = configuration.get<string>('profile') ?? 'acp';
  const homeDirectory = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
  const pluginPath = configuration.get<string>('kanban.pluginPath') ?? '';
  const pluginPackage = configuration.get<string>('kanban.pluginPackage') ?? '';
  const plan = resolveKanbanInstallPlan({
    profile,
    homeDirectory,
    pluginPath,
    pluginPackage,
    pluginsDirectory: kanbanPluginsDirectoryPath()
  });
  const installTarget = plan.kind === 'ready' ? plan.plan.target : '<путь к dsh-kanban>';
  const plugin = await detectKanbanPlugin({
    homeDirectory,
    profile,
    installTarget
  });
  return {
    columns: columns.map((column) => ({
      status: column.status,
      label: column.label,
      cards: column.cards.map((card) => ({
        id: card.id,
        title: card.title,
        status: card.status,
        owner: card.owner,
        branch: card.branch,
        updated: card.updated,
        inBranch: card.inBranch,
        path: card.path
      }))
    })),
    plugin: {
      ...plugin,
      bannerHidden: kanbanBannerHidden,
      ...(plan.kind === 'ready' ? { source: plan.plan.label } : {})
    },
    empty: columns.every((column) => column.cards.length === 0)
  };
}

/** Каталог для GitHub-клонов плагина (#042). */
function kanbanPluginsDirectoryPath(): string {
  return (
    kanbanPluginsDirectory ??
    path.join(
      process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
      '.dsh-vscode',
      'plugins'
    )
  );
}

/** Вывод установки построчно в `Output → DSH`. */
function appendKanbanInstallOutput(chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (line.trim() !== '') {
      outputChannel?.appendLine(`kanban: ${line}`);
    }
  }
}

/** `git remote get-url origin` для проверки владельца локального плагина. */
async function gitRemoteOf(directory: string): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)(
      'git',
      ['-C', directory, 'remote', 'get-url', 'origin'],
      { timeout: 5000 }
    );
    const remote = stdout.trim();
    return remote === '' ? undefined : remote;
  } catch {
    return undefined;
  }
}

/** Проверка package.json локального плагина перед установкой (#042). */
async function verifyLocalKanbanPlugin(packageDir: string): Promise<string | undefined> {
  try {
    const raw = await readFile(path.join(packageDir, 'package.json'), 'utf8');
    const gitRemote = await gitRemoteOf(packageDir);
    const verification = verifyKanbanPackageJson(raw, {
      ...(gitRemote === undefined ? {} : { gitRemote })
    });
    if (!verification.ok) {
      return verification.reason ?? 'package.json не прошёл проверку';
    }
    if (verification.reason !== undefined) {
      outputChannel?.appendLine(`kanban: ${verification.reason}`);
    }
    return undefined;
  } catch (error) {
    return `не найден package.json в ${packageDir}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Диалог ошибки установки: текст ошибки + «Копировать команду»/«Открыть лог». */
async function showKanbanInstallError(
  message: string,
  command?: string | undefined
): Promise<void> {
  outputChannel?.appendLine(`kanban: ${message}`);
  const actions = command === undefined ? ['Открыть лог'] : ['Копировать команду', 'Открыть лог'];
  const choice = await vscode.window.showErrorMessage(
    `DSH Kanban: ${message}`,
    ...actions
  );
  if (choice === 'Копировать команду' && command !== undefined) {
    try {
      await vscode.env.clipboard.writeText(command);
    } catch (error) {
      outputChannel?.appendLine(
        `kanban: не удалось скопировать команду: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  } else if (choice === 'Открыть лог') {
    outputChannel?.show(true);
  }
}

/**
 * «Установить» в баннере (#042): реальная установка `dsh plugin add`.
 * Источник — локальный путь (dsh.kanban.pluginPath), опубликованный пакет
 * (dsh.kanban.pluginPackage) или клон нашего GitHub в globalStorage.
 */
async function installKanbanPluginFromBoard(): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const profile = configuration.get<string>('profile') ?? 'acp';
  const homeDirectory = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
  const planResult = resolveKanbanInstallPlan({
    profile,
    homeDirectory,
    pluginPath: configuration.get<string>('kanban.pluginPath') ?? '',
    pluginPackage: configuration.get<string>('kanban.pluginPackage') ?? '',
    pluginsDirectory: kanbanPluginsDirectoryPath()
  });
  if (planResult.kind === 'error') {
    await showKanbanInstallError(planResult.message, planResult.command);
    return;
  }
  const plan = planResult.plan;
  if (plan.needsClone === true && plan.packageDir !== undefined) {
    const choice = await vscode.window.showInformationMessage(
      `Плагин ${KANBAN_PLUGIN_NAME} ещё не опубликован в npm: пакет с таким именем — чужой. ` +
        'Склонировать наш GitHub-репозиторий и установить его?',
      { modal: true },
      'Склонировать и установить',
      'Указать путь',
      'Отмена'
    );
    if (choice === 'Указать путь') {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'dsh.kanban.pluginPath'
      );
      return;
    }
    if (choice !== 'Склонировать и установить') {
      return;
    }
    const cloneRoot = path.dirname(plan.packageDir);
    const cloned = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Клонирование ${KANBAN_PLUGIN_NAME}`,
        cancellable: false
      },
      async (progress) => {
        progress.report({ message: 'git clone с GitHub…' });
        return await cloneKanbanRepository({
          cloneRoot,
          env: process.env,
          timeoutMs: DEFAULT_INSTALL_TIMEOUT_MS,
          onOutput: appendKanbanInstallOutput
        });
      }
    );
    if (!cloned.ok) {
      await showKanbanInstallError(
        `не удалось склонировать ${KANBAN_PLUGIN_NAME}: ${cloned.error ?? 'см. Output → DSH'}`
      );
      return;
    }
    appendKanbanInstallOutput(`${cloned.output}\n`);
  }

  if (plan.packageDir !== undefined) {
    const problem = await verifyLocalKanbanPlugin(plan.packageDir);
    if (problem !== undefined) {
      await showKanbanInstallError(problem, plan.command);
      return;
    }
  }

  const discovery = await discoverRuntime({
    ...(configuration.get<string>('executablePath') === undefined
      ? {}
      : { executablePath: configuration.get<string>('executablePath') }),
    profile,
    homeDirectory,
    allowNpxFallback: true
  });
  if (discovery.status === 'missing' || discovery.command === undefined) {
    await showKanbanInstallError(discovery.instructions, plan.command);
    return;
  }
  // Запуск из extension host: та же логика, что у ACP-рантайма — Electron
  // может запускать env-node скрипт как Node с ELECTRON_RUN_AS_NODE=1.
  const command = discovery.command.command;
  const isScript = command === 'npx' ? false : /\.[cm]?js$/i.test(command);
  const envNode = isScript ? false : await isEnvNodeScript(command);
  const spawnPlan = buildSpawnPlan({
    command,
    args: [],
    baseEnv: process.env,
    execPath: process.execPath,
    electron: process.versions['electron'] !== undefined,
    isScript,
    envNode
  });
  const executable = spawnPlan.executable;
  const prefixArgs = [
    ...spawnPlan.args,
    ...(discovery.command.source === 'npx' ? ['--yes', '@deepseek-ai/dsh'] : [])
  ];
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ?? process.cwd();
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Установка ${KANBAN_PLUGIN_NAME}`,
      cancellable: false
    },
    async (progress) => {
      progress.report({ message: `${plan.label}: ${plan.target}` });
      outputChannel?.appendLine(
        `kanban: установка (${plan.label}): ${plan.target}; профиль ${profile}`
      );
      return await installKanbanPlugin({
        profile,
        target: plan.target,
        executable,
        prefixArgs,
        env: spawnPlan.env,
        timeoutMs: DEFAULT_INSTALL_TIMEOUT_MS,
        cwd: workspaceRoot,
        onOutput: appendKanbanInstallOutput
      });
    }
  );

  if (!result.ok) {
    const reason = result.timedOut
      ? `установка прервана по таймауту ${String(DEFAULT_INSTALL_TIMEOUT_MS / 1000)} с`
      : `не удалось установить ${KANBAN_PLUGIN_NAME}: ${result.error ?? 'см. Output → DSH'}`;
    await showKanbanInstallError(reason, plan.command);
    return;
  }

  outputChannel?.appendLine(`kanban: плагин установлен (${plan.label})`);
  await postKanbanBoard();
  const answer = await vscode.window.showInformationMessage(
    `Плагин ${KANBAN_PLUGIN_NAME} установлен в профиль ${profile}. ` +
      'Перезагрузите окно, чтобы рантайм подхватил бандл.',
    'Перезагрузить окно'
  );
  if (answer === 'Перезагрузить окно') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

async function postKanbanBoard(): Promise<void> {
  lastBoardData = await buildKanbanBoardData();
  const message = { type: 'boardOpen', data: lastBoardData } as const;
  await chatViewProvider?.postMessage(message);
  // Большая панель не получает lifecycle-broadcast для boardOpen — шлём явно.
  await chatEditor?.post(message);
}

async function hasKanbanBoard(): Promise<boolean> {
  const repoRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ?? process.cwd();
  return isKanbanBoardAvailable({
    enabled: vscode.workspace.getConfiguration('dsh').get<boolean>('kanban.enabled', true),
    tasksDirectoryExists: async () => {
      try {
        const stats = await stat(path.join(repoRoot, '.kanban', 'tasks'));
        return stats.isDirectory();
      } catch {
        return false;
      }
    }
  });
}

/** Пересчёт состояния синхронизации (#030) и индикатор/уведомление. */
async function refreshWorkspaceSync(): Promise<void> {
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  if (workspacePath === undefined) {
    const snapshot = resolveWorkspaceSync({
      runtimeAvailable: false,
      appInstalled: false,
      appWorkspace: false,
      storedSessionCount: 0,
      activeLocked: false,
      storagePath: ''
    });
    lastSyncSnapshot = snapshot;
    applySyncStatus(syncStatusItem, snapshot, COMMAND_IDS.syncDiagnostics);
  sessionsViewHandle?.setSyncState?.(syncStateLabel(snapshot.state));
    lastSyncState = snapshot.state;
    return;
  }
  const home = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
  // Канонический путь: симлинки не должны ломать сопоставление с DSH.
  const canonical = await realpath(workspacePath).catch(() => workspacePath);
  let appInstalled = false;
  let appWorkspaces: readonly string[] = [];
  try {
    const app = await detectDshApp({
      homeDirectory: home,
      platform: process.platform,
      ...(process.env['LOCALAPPDATA'] === undefined
        ? {}
        : { localAppData: process.env['LOCALAPPDATA'] }),
      exists: (filePath) =>
        stat(filePath)
          .then(() => true)
          .catch(() => false),
      readDir: (directory) => readdir(directory),
      readFile: (filePath) => readFile(filePath, 'utf8')
    });
    appInstalled = app.installed;
    appWorkspaces = app.workspaces;
  } catch {
    // приложение не найдено/реестр недоступен
  }
  // Не запускаем discovery/`dsh --version` на каждый refresh: берём уже
  // подключённый рантайм; состояние обновится по onRuntimeState.
  const runtime = dshRuntime;
  const runtimeAvailable = runtime !== undefined && runtime.state !== 'failed';
  const runtimeSource = runtime?.diagnostics.displayPath;
  const runtimeVersion = runtime?.version.dsh;
  let storedSessionCount = 0;
  let activeLocked = false;
  try {
    const stored = await sessionStore.list(canonical);
    storedSessionCount = stored.sessions.length;
    const activeId = sessionManager?.state.sessionId;
    if (activeId !== null && activeId !== undefined) {
      const normalized = activeId.replace(/^session-/, '');
      activeLocked = stored.sessions.some(
        (session) =>
          session.locked &&
          session.summary.id.replace(/^session-/, '') === normalized
      );
    }
  } catch {
    // нет хранилища — offline/standalone
  }
  const snapshot = resolveWorkspaceSync({
    runtimeAvailable,
    ...(runtimeSource === undefined ? {} : { runtimeSource }),
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    appInstalled,
    appWorkspace: appKnowsWorkspace(appWorkspaces, canonical),
    storedSessionCount,
    activeLocked,
    storagePath: workspaceStoragePath(home, canonical)
  });
  lastSyncSnapshot = snapshot;
  applySyncStatus(syncStatusItem, snapshot, COMMAND_IDS.syncDiagnostics);
  sessionsViewHandle?.setSyncState?.(syncStateLabel(snapshot.state));
  if (syncStateChanged(lastSyncState, snapshot.state)) {
    const message = `DSH: синхронизация — ${syncStateLabel(snapshot.state)}`;
    void vscode.window.showInformationMessage(message);
    outputChannel?.appendLine(message);
  }
  lastSyncState = snapshot.state;
  outputChannel?.appendLine(`sync: ${syncDiagnostics(snapshot).replaceAll('\n', '; ')}`);
}

/** Следить за логом активной сессии, даже если транскрипт не открыт. */
async function startLiveMirrorForActiveSession(): Promise<void> {
  const sessionId = sessionManager?.state.sessionId;
  if (sessionId === null || sessionId === undefined) {
    return;
  }
  const normalized = sessionId.replace(/^session-/, '');
  if (liveMirrors.has(normalized)) {
    return;
  }
  await startLiveMirror(normalized, '');
}

/** Начать live-tail лога открытого read-only транскрипта (#034). */
async function startLiveMirror(sessionId: string, text: string): Promise<void> {
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  if (workspacePath === undefined) {
    return;
  }
  const filePath = await sessionStore.sessionFile(workspacePath, sessionId);
  if (filePath === null) {
    return;
  }
  const log = new LiveSessionLog({
    filePath,
    sessionId,
    readFile: (pathToRead) => readFile(pathToRead),
    stat: async (pathToStat) => ({ size: (await stat(pathToStat)).size })
  });
  await log.start();
  liveMirrors.set(sessionId.replace(/^session-/, ''), { log, text });
}

/** Дописать новые сообщения приложения в открытые транскрипты. */
async function pollLiveMirrors(): Promise<void> {
  for (const [sessionId, mirror] of liveMirrors) {
    const messages = await mirror.log.poll().catch(() => []);
    if (messages.length === 0) {
      continue;
    }
    for (const message of messages) {
      activeRuntime?.chat.appendExternalMessage(sessionId, message.role, message.text);
    }
    const appended = messages
      .map(
        (message) =>
          `${message.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${message.text}`
      )
      .join('\n\n');
    mirror.text = mirror.text === '' ? appended : `${mirror.text}\n\n${appended}`;
    updateSessionHistory(sessionId, mirror.text);
  }
}

/**
 * DTO списка сессий для webview-панели (#026): ACP `SessionManager` + сессии
 * хранилища DSH (#025). Хранилище дополняет заголовки и даёт сессии, которых
 * нет в ACP list; ошибка ACP не скрывает сохранённые сессии.
 */
async function buildSessionsGroup(): Promise<SessionsGroupDto> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const workspaceName = folder?.name ?? 'no workspace';
  const workspacePath = folder?.uri?.fsPath;
  const manager = sessionManager;
  const activeId = manager?.state.sessionId ?? null;
  let acpSessions: readonly DshSessionSummary[] = [];
  let error: string | undefined;
  if (manager === null) {
    error = 'менеджер сессий не подключён: откройте воркспейс';
  } else {
    try {
      acpSessions = await manager.list();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
  }
  let storedSessions: readonly DshSessionSummary[] = [];
  if (workspacePath !== undefined) {
    try {
      const stored = await sessionStore.list(workspacePath);
      for (const warning of stored.warnings) {
        outputChannel?.appendLine(`sessions: ${warning}`);
      }
      storedSessions = stored.sessions.map((session) => session.summary);
    } catch (failure) {
      outputChannel?.appendLine(
        `sessions: не удалось прочитать хранилище: ${failure instanceof Error ? failure.message : String(failure)}`
      );
    }
  }
  return buildSessionsGroupDto({
    workspaceName,
    acpSessions,
    storedSessions,
    activeId,
    ...(error === undefined ? {} : { error })
  });
}

/** `DSH: Install Runtime` (#028): согласие → скачивание в globalStorage. */
async function installBundledRuntimeFromUi(): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const downloadUrl = configuration.get<string>('runtime.downloadUrl') ?? '';
  const checksum = configuration.get<string>('runtime.checksum') ?? '';
  if (downloadUrl.trim() === '' || checksum.trim() === '') {
    const choice = await vscode.window.showErrorMessage(
      'DSH: не настроен источник рантайма (dsh.runtime.downloadUrl и dsh.runtime.checksum).',
      'Открыть настройки'
    );
    if (choice === 'Открыть настройки') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'dsh.runtime');
    }
    return;
  }
  const storage = extensionContext?.globalStorageUri?.fsPath;
  if (storage === undefined) {
    await vscode.window.showErrorMessage('DSH: нет globalStorage — установка рантайма невозможна.');
    return;
  }
  const consent = await vscode.window.showInformationMessage(
    `Скачать DSH ${PINNED_DSH_VERSION} в каталог расширения (${storage})? ` +
      'Системные каталоги не используются.',
    { modal: true },
    'Скачать',
    'Отмена'
  );
  if (consent !== 'Скачать') {
    return;
  }
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Установка DSH ${PINNED_DSH_VERSION}`,
      cancellable: false
    },
    async (progress) =>
      await installBundledRuntime({
        globalStorageDirectory: storage,
        downloadUrl,
        checksum,
        onProgress: (message) => {
          progress.report({ message });
          outputChannel?.appendLine(`runtime: ${message}`);
        }
      })
  );
  if (!result.ok) {
    const choice = await vscode.window.showErrorMessage(
      `DSH: не удалось установить рантайм: ${result.error ?? 'см. Output → DSH'}`,
      'Указать путь',
      'Открыть лог'
    );
    if (choice === 'Указать путь') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'dsh.executablePath');
    } else if (choice === 'Открыть лог') {
      outputChannel?.show(true);
    }
    return;
  }
  outputChannel?.appendLine(`runtime: установлен ${result.version}: ${result.command}`);
  const reload = await vscode.window.showInformationMessage(
    `DSH runtime ${result.version} установлен. Перезагрузить окно, чтобы расширение его подхватило?`,
    'Перезагрузить окно'
  );
  if (reload === 'Перезагрузить окно') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

function isExecutableFile(filePath: string): Promise<boolean> {
  return stat(filePath)
    .then((stats) => stats.isFile())
    .catch(() => false);
}

async function appInstalled(): Promise<boolean> {
  const candidates = [
    '/Applications/DeepSeek Harness.app',
    '/Applications/DSH.app',
    process.env['LOCALAPPDATA'] === undefined
      ? ''
      : `${process.env['LOCALAPPDATA']}/Programs/DeepSeek Harness/DSH.exe`,
    '/opt/deepseek-harness/dsh'
  ].filter((candidate) => candidate !== '');
  for (const candidate of candidates) {
    const exists = await stat(candidate).then(
      () => true,
      () => false
    );
    if (exists) {
      return true;
    }
  }
  return false;
}

/** Воркспейсы из реестра приложения DSH (`~/.dsh/workspaces/*.json`). */
async function appWorkspaces(): Promise<string[]> {
  const directory = path.join(
    process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
    '.dsh',
    'workspaces'
  );
  try {
    const entries = await readdir(directory);
    const workspaces: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) {
        continue;
      }
      try {
        const parsed = JSON.parse(await readFile(path.join(directory, entry), 'utf8')) as {
          path?: unknown;
        };
        if (typeof parsed.path === 'string' && parsed.path.trim() !== '') {
          workspaces.push(parsed.path);
        }
      } catch {
        // битый файл реестра не должен ломать онбординг
      }
    }
    return workspaces;
  } catch {
    return [];
  }
}

/** Приложение DSH: установлено и какие папки уже знает. */
async function appEnvironment(): Promise<{
  installed: boolean;
  workspaces: readonly string[];
}> {
  const installed = await appInstalled();
  return { installed, workspaces: installed ? await appWorkspaces() : [] };
}

async function whichDsh(): Promise<string | null> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout } = await promisify(execFile)('which', ['dsh']);
    const value = stdout.trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

let onboarding: OnboardingController | undefined;

function setupOnboarding(): OnboardingController {
  onboarding ??= new OnboardingController({
    detect: async () =>
      detectEnvironment({
        settingPath: vscode.workspace.getConfiguration('dsh').get<string>('executablePath'),
        bundledPath:
          globalStorageRuntimePath === undefined
            ? undefined
            : bundledRuntimeCommand(globalStorageRuntimePath),
        profile: vscode.workspace.getConfiguration('dsh').get<string>('profile') ?? 'acp',
        pinnedVersion: PINNED_DSH_VERSION,
        homeDirectory: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
        workspacePath: vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ?? '',
        isFile: isExecutableFile,
        which: whichDsh,
        app: await appEnvironment()
      }),
    ui: {
      ask: async (state) => {
        const answer = await vscode.window.showInformationMessage(
          `DSH runtime не найден (${state.scenario}). Установить закреплённую версию ${PINNED_DSH_VERSION} (≈120 МБ)?`,
          'Установить рантайм',
          'Указать путь',
          'Документация',
          'Повторить'
        );
        switch (answer) {
          case 'Установить рантайм':
            return 'install';
          case 'Указать путь':
            return 'path';
          case 'Документация':
            return 'docs';
          case 'Повторить':
            return 'retry';
          default:
            return 'dismiss';
        }
      },
      askPath: async () =>
        vscode.window.showInputBox({
          prompt: 'Путь к исполняемому файлу dsh',
          value: vscode.workspace.getConfiguration('dsh').get<string>('executablePath') ?? ''
        }),
      showProgress: (message) => outputChannel?.appendLine(message),
      showError: (message) => {
        void vscode.window.showErrorMessage(message);
      },
      showInfo: (message) => {
        void vscode.window.showInformationMessage(message);
      }
    },
    installRuntime: async () => {
      const storage = globalStorageRuntimePath;
      if (storage === undefined) {
        throw new Error('нет globalStorage для установки рантайма');
      }
      const configuration = vscode.workspace.getConfiguration('dsh');
      const downloadUrl = configuration.get<string>('runtime.downloadUrl') ?? '';
      const checksum = configuration.get<string>('runtime.checksum') ?? '';
      if (downloadUrl.trim() === '' || checksum.trim() === '') {
        throw new Error(
          'не заданы dsh.runtime.downloadUrl и dsh.runtime.checksum (артефакт #017)'
        );
      }
      const result = await installBundledRuntime({
        globalStorageDirectory: storage,
        downloadUrl,
        checksum,
        onProgress: (message) => outputChannel?.appendLine(`runtime: ${message}`)
      });
      if (!result.ok) {
        throw new Error(result.error ?? 'установка рантайма не удалась');
      }
      return result.command;
    },
    saveExecutablePath: async (value) => {
      await vscode.workspace
        .getConfiguration('dsh')
        .update('executablePath', value, vscode.ConfigurationTarget.Global);
    },
    restartRuntime: async () => {
      // Выбор применён без reload: перезапускаем ACP-мост и статус-бар.
      await workspaceLifecycle?.retry();
      refreshStatusAfterRuntime();
    },
    openDocs: async () => {
      const readme = vscode.Uri.parse('https://github.com/deepseek-ai/deepseek-harness#readme');
      if (typeof vscode.env?.openExternal === 'function') {
        await vscode.env.openExternal(readme);
      }
    },
    log: (line) => outputChannel?.appendLine(line)
  });
  return onboarding;
}

/** Версия выбранного рантайма для диагностики (§16). */
async function runtimeVersion(command: string): Promise<string | undefined> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout } = await promisify(execFile)(command, ['--version'], {
      timeout: 5000
    });
    const version = stdout.trim().split(/\r?\n/).at(-1)?.trim();
    return version === '' ? undefined : version;
  } catch {
    return undefined;
  }
}

/** После retry не затираем running статусом idle из lifecycle. */
function refreshStatusAfterRuntime(): void {
  if (dshRuntime !== undefined) {
    updateStatusBarRuntime(dshRuntime.state);
  } else {
    updateStatusBar();
  }
}

/** Детект + онбординг + предложение добавить папку в приложение DSH. */
async function runOnboarding(forceRestart = false): Promise<void> {
  try {
    const state = await setupOnboarding().ensure();
    if (state.runtime !== null) {
      const version = await runtimeVersion(state.runtime.command);
      outputChannel?.appendLine(
        `онбординг: выбран ${state.runtime.source}: ${state.runtime.command} (версия ${version ?? '?'})`
      );
      // `DSH: Setup Runtime`: рантайм появился/изменился, а мост failed или
      // ещё не был подключён (failed до applyRuntimeHandle).
      if (
        dshRuntime?.state === 'failed' ||
        (forceRestart && dshRuntime === undefined)
      ) {
        await workspaceLifecycle?.retry();
        refreshStatusAfterRuntime();
        outputChannel?.appendLine('онбординг: ACP-мост перезапущен с новым рантаймом');
      }
    }
    await maybeSuggestAppWorkspace(state);
  } catch (error) {
    outputChannel?.appendLine(
      `онбординг: ошибка — ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/** `app`-сценарий: приложение знает не эту папку — предложить выбор один раз. */
async function maybeSuggestAppWorkspace(state: {
  readonly appInstalled: boolean;
  readonly appWorkspace: boolean;
}): Promise<void> {
  if (!state.appInstalled || state.appWorkspace) {
    return;
  }
  if ((await onboardingMemento?.get<boolean>('dsh.onboarding.appWorkspaceHandled')) === true) {
    return;
  }
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  const answer = await vscode.window.showInformationMessage(
    'Приложение DSH установлено, но эта папка не в его воркспейсах.',
    'Добавить как воркспейс DSH',
    'Работать отдельно'
  );
  if (answer === undefined) {
    return;
  }
  await onboardingMemento?.update('dsh.onboarding.appWorkspaceHandled', true);
  if (answer === 'Добавить как воркспейс DSH' && folder !== undefined) {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    try {
      if (process.platform === 'darwin') {
        await promisify(execFile)('open', ['-a', 'DeepSeek Harness', folder]);
      } else {
        await vscode.env.openExternal(vscode.Uri.file(folder));
      }
      outputChannel?.appendLine(`онбординг: папка ${folder} открыта в приложении DSH`);
    } catch (error) {
      outputChannel?.appendLine(
        `онбординг: не удалось открыть папку в DSH — ${error instanceof Error ? error.message : String(error)}`
      );
    }
  } else {
    outputChannel?.appendLine('онбординг: выбран standalone-режим для этой папки');
  }
}

async function runCommand(command: CommandId): Promise<void> {
  if (command === COMMAND_IDS.syncDiagnostics) {
    const snapshot = lastSyncSnapshot;
    if (snapshot === undefined) {
      await refreshWorkspaceSync();
    }
    const current = lastSyncSnapshot;
    if (current !== undefined) {
      await vscode.window.showInformationMessage(syncDiagnostics(current), { modal: true });
    }
    return;
  }
  if (command === COMMAND_IDS.setupRuntime) {
    await runOnboarding(true);
    const state = setupOnboarding().state;
    await vscode.window.showInformationMessage(
      state?.runtime === null || state?.runtime === undefined
        ? `DSH: рантайм не найден (${state?.scenario ?? 'missing'}).`
        : `DSH: выбран рантайм ${state.runtime.source}: ${state.runtime.command}`
    );
    return;
  }
  if (command === COMMAND_IDS.installRuntime) {
    await installBundledRuntimeFromUi();
    return;
  }
  if (command === COMMAND_IDS.openSessionsPanel) {
    await chatViewProvider?.postMessage({ type: 'sessionsOpen', group: await buildSessionsGroup() });
    return;
  }
  if (command === COMMAND_IDS.openRight) {
    await focusDsh(layoutPorts());
    await moveDshToRight(layoutPorts());
    return;
  }
  if (command === COMMAND_IDS.openChat) {
    await chatEditor?.open(vscode.ViewColumn.Beside);
    return;
  }
  if (command === COMMAND_IDS.showBoard) {
    if (!(await hasKanbanBoard())) {
      await vscode.window.showInformationMessage(
        'Kanban: в проекте нет .kanban/tasks или доска выключена настройкой dsh.kanban.enabled.'
      );
      return;
    }
    boardVisible = true;
    chatEditor?.setActiveTab('board');
    await chatEditor?.open(vscode.ViewColumn.Beside);
    await kanbanProvider?.refresh();
    await postKanbanBoard();
    return;
  }
  if (command === COMMAND_IDS.openBoard) {
    if (!(await hasKanbanBoard())) {
      await vscode.window.showInformationMessage(
        'Kanban: в проекте нет .kanban/tasks или доска выключена настройкой dsh.kanban.enabled.'
      );
      return;
    }
    boardVisible = true;
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    await kanbanProvider?.refresh();
    await postKanbanBoard();
    return;
  }
  if (command === COMMAND_IDS.openTaskBoard) {
    await kanbanProvider?.refresh();
    try {
      await vscode.commands.executeCommand('dsh.kanban.focus');
    } catch {
      // view может быть недоступен в тестовом/скрытом окружении
    }
    return;
  }
  if (command === COMMAND_IDS.reportDiagnostics) {
    if (activeRuntime === undefined) {
      await vscode.window.showInformationMessage(
        'DSH: Report Diagnostics — нет активного воркспейса.'
      );
      return;
    }
    try {
      const report = await activeRuntime.reportDiagnostics();
      await vscode.window.showInformationMessage(
        `DSH: диагностика отправлена агенту (${String(report.total)} шт.).`
      );
    } catch (error) {
      await vscode.window.showErrorMessage(
        `DSH: не удалось отправить диагностику: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return;
  }
  if (command === COMMAND_IDS.reloadContext) {
    if (activeRuntime === undefined) {
      await vscode.window.showInformationMessage(
        'DSH: Reload Context — нет активного воркспейса.'
      );
      return;
    }
    await activeRuntime.reloadContext();
    lastContextPack = activeRuntime.contextPack;
    contextInspector?.setPack((activeRuntime.contextPack ?? null) as ContextPack | null);
    const inspector = buildContextInspector(activeRuntime.contextPack as ContextPack);
    await vscode.window.showInformationMessage(
      `DSH: контекст перезагружен — ${String(inspector.stats.rules)} правил, ${String(inspector.stats.skills)} скилов, ${String(inspector.stats.files)} файлов.`
    );
    return;
  }
  if (command === COMMAND_IDS.showContextInspector) {
    try {
      await vscode.commands.executeCommand('dsh.context.focus');
    } catch {
      // view может быть скрыт/недоступен — сообщение ниже всё равно покажем
    }
    const pack = lastContextPack as
      | {
          files?: readonly unknown[];
          skills?: readonly unknown[];
          rules?: readonly unknown[];
          stats?: { durationMs?: number };
        }
      | undefined;
    await vscode.window.showInformationMessage(
      pack === undefined
        ? 'DSH: контекст ещё не загружен (нет активного воркспейса).'
        : `DSH контекст: файлов ${pack.files?.length ?? 0}, скилов ${pack.skills?.length ?? 0}, правил ${pack.rules?.length ?? 0} (${pack.stats?.durationMs ?? 0} мс).`
    );
    return;
  }
  if (command === COMMAND_IDS.choosePrimaryWorkspace) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length < 2) {
      await vscode.window.showInformationMessage(
        'DSH: multi-root не открыт — primary совпадает с единственной папкой.'
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      folders.map((folder) => folder.name),
      { placeHolder: 'Primary воркспейс DSH' }
    );
    if (picked !== undefined) {
      await vscode.workspace
        .getConfiguration('dsh')
        .update('primaryWorkspace', picked, vscode.ConfigurationTarget.Workspace);
      await refreshWorkspaceIdentity();
      updateStatusBar();
    }
    return;
  }
  if (command === COMMAND_IDS.openSettings) {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'dsh');
    void chatViewProvider?.postMessage({ type: 'settingsOpen', values: currentSettings() });
    return;
  }
  await vscode.window.showInformationMessage(
    `${COMMAND_TITLES[command]}: заглушка каркаса, реализуется в следующих задачах.`
  );
}

/**
 * `DSH: Prune Workspaces` — GC реестра воркспейсов: удаляет записи, которые
 * не открывали дольше `dsh.workspace.keepDays` дней.
 */
async function pruneWorkspaces(): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const registryDirectory = configuration.get<string>('workspace.registryPath');
  const keepDays = configuration.get<number>('workspace.keepDays');

  const options: { registryDir?: string; keepDays?: number } = {};
  if (typeof registryDirectory === 'string' && registryDirectory.trim() !== '') {
    options.registryDir = translateWorkspacePath(registryDirectory, {
      remoteName: vscode.env?.remoteName,
      platform: process.platform
    });
  }
  if (typeof keepDays === 'number' && Number.isFinite(keepDays)) {
    options.keepDays = keepDays;
  }

  try {
    const registry = new WorkspaceRegistry(options);
    const removed = await registry.prune();
    const message =
      removed.length === 0
        ? 'DSH: в реестре воркспейсов нечего чистить.'
        : `DSH: удалено записей реестра — ${String(removed.length)}.`;
    await vscode.window.showInformationMessage(message);
    if (removed.length > 0) {
      logLine(`реестр воркспейсов: удалено ${removed.join(', ')}`);
    }
  } catch (error) {
    await vscode.window.showErrorMessage(
      `DSH: не удалось почистить реестр воркспейсов: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

let outputChannel: vscode.OutputChannel | undefined;

function logLine(line: string): void {
  outputChannel?.appendLine(line);
}
