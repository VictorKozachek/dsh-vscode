import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const moduleApi = require('node:module');

/**
 * Активация расширения без запуска VS Code: подменяем `vscode` на заглушку,
 * которая записывает созданные элементы UI и зарегистрированные команды.
 */
function createFakeVscode({ settings = {} } = {}) {
  const state = {
    statusBar: undefined,
    output: [],
    messages: [],
    errors: [],
    executed: [],
    commands: new Map(),
    changeListeners: [],
    viewProviders: new Map(),
    webviewMessages: [],
    webviewListeners: [],
    settings,
    openedExternal: [],
    fsExisting: new Set(),
    workspaceFolders: [{ name: 'demo-project', index: 0, uri: { fsPath: '/demo-project' } }]
  };

  class FakeTreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState;
      this.description = '';
      this.tooltip = '';
      this.contextValue = '';
      this.command = undefined;
      this.iconPath = undefined;
      this.id = undefined;
    }
  }
  class FakeThemeIcon {
    constructor(id) {
      this.id = id;
    }
  }
  class FakeEventEmitter {
    constructor() {
      this.listeners = new Set();
      this.event = (listener) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
      };
    }
    fire(value) {
      for (const listener of this.listeners) {
        listener(value);
      }
    }
    dispose() {
      this.listeners.clear();
    }
  }

  const fake = {
    EventEmitter: FakeEventEmitter,
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    Uri: {
      joinPath(uri, ...parts) {
        const joined = [uri.path, ...parts].join('/');
        return { path: joined, fsPath: joined, toString: () => `file://${joined}` };
      },
      file(filePath) {
        return { path: filePath, fsPath: filePath, toString: () => `file://${filePath}` };
      },
      parse(value) {
        return { path: value, fsPath: value, toString: () => value };
      }
    },
    TreeItem: FakeTreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: FakeThemeIcon,
    RelativePattern: class RelativePattern {
      constructor(base, pattern) {
        this.base = base;
        this.pattern = pattern;
      }
    },
    env: {
      language: 'ru',
      async openExternal(uri) {
        state.openedExternal.push(uri.fsPath);
        if (state.openExternalError !== undefined) {
          throw new Error(state.openExternalError);
        }
        return true;
      }
    },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    window: {
      createStatusBarItem(id, alignment, priority) {
        const item = {
          id,
          alignment,
          priority,
          text: '',
          name: '',
          tooltip: '',
          command: '',
          visible: false,
          show() {
            this.visible = true;
          },
          hide() {
            this.visible = false;
          },
          dispose() {
            this.disposed = true;
          }
        };
        if (id === 'dsh.status') {
          state.statusBar = item;
        } else if (id === 'dsh.sync') {
          state.syncStatusBar = item;
        }
        return item;
      },
      createOutputChannel(name) {
        return {
          name,
          appendLine(line) {
            state.output.push(line);
          },
          show() {
            state.outputShown = true;
          },
          dispose() {}
        };
      },
      async showInformationMessage(message) {
        state.messages.push(message);
        return undefined;
      },
      async showErrorMessage(message, ...actions) {
        state.errors.push(message);
        state.errorActions ??= [];
        state.errorActions.push(actions);
        // Тест может придержать диалог (errorGate), чтобы проверить состояние
        // до нажатия кнопки, и только потом ответить (state.errorAction).
        if (state.errorGate !== undefined) {
          await state.errorGate;
        }
        const action = state.errorAction;
        state.errorAction = undefined;
        return action;
      },
      async showWarningMessage(message, ...actions) {
        state.messages.push(message);
        state.warningActions ??= [];
        state.warningActions.push(actions);
        return undefined;
      },
      async showQuickPick(items) {
        return typeof state.quickPick === 'string' ? state.quickPick : items[0];
      },
      async showTextDocument(document) {
        state.shownDocuments ??= [];
        state.shownDocuments.push(document.uri.fsPath);
        return { document };
      },
      registerWebviewViewProvider(viewType, provider) {
        state.viewProviders.set(viewType, provider);
        return { dispose() {} };
      },
      registerTreeDataProvider(viewId, provider) {
        state.treeProviders ??= new Map();
        state.treeProviders.set(viewId, provider);
        return { dispose() {} };
      },
      createTreeView(viewId, options) {
        state.treeViews ??= new Map();
        state.treeViews.set(viewId, options);
        return {
          onDidChangeVisibility(listener) {
            state.treeVisibilityListeners ??= [];
            state.treeVisibilityListeners.push(listener);
            return { dispose() {} };
          },
          dispose() {}
        };
      },
      async showInputBox() {
        return state.inputValue;
      },
      createWebviewPanel(viewType, title, column, options) {
        const panel = {
          viewType,
          title,
          column,
          options,
          webview: {
            options: {},
            html: '',
            cspSource: 'vscode-resource:',
            asWebviewUri: (uri) => uri,
            postMessage: async (message) => {
              state.panelMessages ??= [];
              state.panelMessages.push(message);
              return true;
            },
            onDidReceiveMessage(listener) {
              panel.webview.listener = listener;
              return { dispose() {} };
            }
          },
          reveal(column, preserveFocus) {
            panel.revealArgs = [column, preserveFocus];
          },
          onDidDispose(listener) {
            panel.disposeListener = listener;
            return { dispose() {} };
          },
          dispose() {
            panel.disposed = true;
          }
        };
        state.webviewPanels ??= [];
        state.webviewPanels.push(panel);
        return panel;
      },
      registerWebviewPanelSerializer(viewType, serializer) {
        state.panelSerializers ??= new Map();
        state.panelSerializers.set(viewType, serializer);
        return { dispose() {} };
      }
    },
    commands: {
      registerCommand(id, handler) {
        state.commands.set(id, handler);
        return { dispose() {} };
      },
      async executeCommand(id, ...args) {
        state.executed.push({ id, args });
        return undefined;
      }
    },
    workspace: {
      fs: {
        async stat(uri) {
          if (state.fsExisting.has(uri.fsPath)) {
            return { type: 1 };
          }
          throw new Error('ENOENT');
        },
        async readFile() {
          throw new Error('ENOENT');
        }
      },
      get workspaceFolders() {
        return state.workspaceFolders;
      },
      name: 'demo-project',
      getConfiguration(section) {
        return {
          get(key) {
            return state.settings[`${section}.${key}`];
          },
          async update(key, value) {
            state.settings[`${section}.${key}`] = value;
          }
        };
      },
      onDidChangeWorkspaceFolders(listener) {
        state.changeListeners.push(listener);
        return { dispose() {} };
      },
      registerTextDocumentContentProvider() {
        return { dispose() {} };
      },
      async findFiles() {
        return (state.kanbanFiles ?? []).map((fsPath) => ({ fsPath }));
      },
      createFileSystemWatcher() {
        state.watcherHandlers ??= {};
        return {
          onDidCreate(listener) {
            state.watcherHandlers.create = listener;
            return { dispose() {} };
          },
          onDidChange(listener) {
            state.watcherHandlers.change = listener;
            return { dispose() {} };
          },
          onDidDelete(listener) {
            state.watcherHandlers.delete = listener;
            return { dispose() {} };
          },
          dispose() {}
        };
      },
      async openTextDocument(filePath) {
        state.openedDocuments ??= [];
        state.openedDocuments.push(filePath);
        return { uri: { fsPath: filePath } };
      }
    }
  };

  return { fake, state };
}

function loadExtensionWithFakeVscode(fake) {
  const bundlePath = path.join(repoRoot, 'extension', 'dist', 'extension.js');
  // Бандл держит `require('vscode')` в кэше модуля, поэтому каждый тест
  // загружает его заново со своей заглушкой.
  delete require.cache[bundlePath];

  const originalLoad = moduleApi._load;
  moduleApi._load = function load(request, ...rest) {
    if (request === 'vscode') {
      return fake;
    }
    return originalLoad.call(this, request, ...rest);
  };
  try {
    return require(bundlePath);
  } finally {
    moduleApi._load = originalLoad;
  }
}

function resolveChatView(state) {
  const provider = state.viewProviders.get('dsh.chat');
  const view = {
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      async postMessage(message) {
        state.webviewMessages.push(message);
        return true;
      },
      onDidReceiveMessage(listener) {
        state.webviewListeners.push(listener);
        return { dispose() {} };
      },
      asWebviewUri(uri) {
        return { toString: () => uri.toString() };
      }
    },
    onDidDispose() {
      return { dispose() {} };
    }
  };
  provider.resolveWebviewView(view);
  // Настоящий webview присылает ready; без него provider держит сообщения в
  // очереди (гонка resolve→ready, #036).
  const listener = state.webviewListeners.at(-1);
  if (typeof listener === 'function') {
    void listener({ type: 'ready' });
  }
  return view;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('активация: New Session открывает форму и создаёт сессию с выбором', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.defaultModel': 'deepseek-v4' }
  });
  const extension = loadExtensionWithFakeVscode(fake);
  const globalState = new Map();
  const context = {
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: {
      get(key, fallback) {
        return globalState.has(key) ? globalState.get(key) : fallback;
      },
      async update(key, value) {
        globalState.set(key, value);
      }
    }
  };
  extension.activate(context);
  resolveChatView(state);

  const created = [];
  extension.setSessionManager({
    state: { workspaceId: 'ws', sessionId: null, title: null, status: 'idle', turnId: null, updatedAt: '' },
    async create(options) {
      created.push(options);
      return { sessionId: 'sess-1', title: options.title ?? null };
    },
    on() {
      return { dispose() {} };
    },
    async list() {
      return [];
    }
  });

  await state.commands.get('dsh.newSession')();
  await tick();
  const open = state.webviewMessages.find((message) => message.type === 'newSessionOpen');
  assert.ok(open, 'форма открыта');
  assert.equal(open.form.values.model, 'deepseek-v4');
  const standard = open.form.presets.find((preset) => preset.id === 'standard');
  assert.ok(standard, 'standard есть в форме');
  assert.equal(standard.description, undefined, 'без русского описания для en-UI');

  await state.webviewListeners.at(-1)({
    type: 'newSessionSubmit',
    values: {
      preset: 'standard',
      model: 'deepseek-v4',
      sandbox: 'danger-full-access',
      approval: 'never',
      title: '',
      confirmDanger: true
    }
  });
  await tick();
  await tick();

  assert.equal(created.length, 1);
  assert.equal(created[0].preset, 'standard');
  assert.equal(created[0].model, 'deepseek-v4');
  assert.equal(created[0].sandbox, 'danger-full-access');
  assert.equal(created[0].approval, 'never');
  assert.match(created[0].title, /^standard · /);
  assert.ok(state.webviewMessages.some((message) => message.type === 'newSessionClose'));
  assert.deepEqual(globalState.get('dsh.newSession.last'), {
    preset: 'standard',
    model: 'deepseek-v4',
    sandbox: 'danger-full-access',
    approval: 'never'
  });
});

test('#030: openInApp без приложения не падает и сообщает', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });
  await state.commands.get('dsh.sessions.openInApp')();
  assert.ok(
    state.messages.some((message) => /приложение не найдено/.test(message)),
    'сообщение об отсутствии приложения'
  );
  assert.deepEqual(state.openedExternal, []);
  await extension.deactivate();
});

test('#030: openInApp открывает найденное приложение', async () => {
  const candidate =
    process.platform === 'darwin'
      ? '/Applications/DeepSeek Harness.app'
      : process.platform === 'win32'
        ? `${process.env.LOCALAPPDATA ?? 'C:/Users/u/AppData/Local'}/Programs/DeepSeek Harness/DSH.exe`
        : '/opt/deepseek-harness/dsh';
  const { fake, state } = createFakeVscode();
  state.fsExisting.add(candidate);
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });
  await state.commands.get('dsh.sessions.openInApp')();
  assert.deepEqual(state.openedExternal, [candidate]);
  await extension.deactivate();
});

test('#030: openInApp ловит отказ ОС открыть приложение', async () => {
  const candidate =
    process.platform === 'darwin'
      ? '/Applications/DeepSeek Harness.app'
      : process.platform === 'win32'
        ? `${process.env.LOCALAPPDATA ?? 'C:/Users/u/AppData/Local'}/Programs/DeepSeek Harness/DSH.exe`
        : '/opt/deepseek-harness/dsh';
  const { fake, state } = createFakeVscode();
  state.fsExisting.add(candidate);
  state.openExternalError = 'permission denied';
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });
  await state.commands.get('dsh.sessions.openInApp')();
  assert.ok(
    state.messages.some((message) => /не удалось открыть приложение/.test(message)),
    'ошибка открытия показана пользователю'
  );
  await extension.deactivate();
});

test('активация: статус-бар показывает имя открытой папки', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs') }
  });
  const extension = loadExtensionWithFakeVscode(fake);
  const context = { subscriptions: [] };

  extension.activate(context);
  for (let attempt = 0; attempt < 100 && state.syncStatusBar.text === ''; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  // Имя папки не должно зависеть от гонки lifecycle: дальше статус может
  // смениться на loading/failed, но workspace-сегмент остаётся.
  assert.match(state.statusBar.text, /^DSH · demo-project · /);
  assert.equal(state.statusBar.visible, true);
  assert.match(
    state.syncStatusBar.text,
    /^DSH · (synced with app|standalone|offline|locked · read-only)$/
  );
  assert.equal(state.syncStatusBar.command, 'dsh.sync.diagnostics');
  assert.equal(state.syncStatusBar.visible, true);

  state.workspaceFolders = [{ name: 'other-project', index: 0 }];
  for (const listener of state.changeListeners) {
    listener({ added: [], removed: [] });
  }
  for (
    let attempt = 0;
    attempt < 200 && !/^DSH · other-project · /.test(state.statusBar.text);
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.match(state.statusBar.text, /^DSH · other-project · /);

  await extension.deactivate();
  assert.equal(state.statusBar.disposed, true);
});

test('активация: все команды каркаса зарегистрированы и вызываются без ошибок', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  const context = { subscriptions: [] };

  extension.activate(context);

  const commandIds = [...state.commands.keys()].sort();
  assert.deepEqual(commandIds, [
    'dsh.choosePrimaryWorkspace',
    'dsh.installRuntime',
    'dsh.kanban.openBoard',
    'dsh.kanban.openCard',
    'dsh.kanban.refresh',
    'dsh.newSession',
    'dsh.openChat',
    'dsh.openRight',
    'dsh.openSettings',
    'dsh.openTaskBoard',
    'dsh.pruneWorkspaces',
    'dsh.reloadContext',
    'dsh.reportDiagnostics',
    'dsh.resumeLastSession',
    'dsh.revertLastEdit',
    'dsh.sessions.create',
    'dsh.sessions.delete',
    'dsh.sessions.openInApp',
    'dsh.sessions.openPanel',
    'dsh.sessions.openTranscript',
    'dsh.sessions.refresh',
    'dsh.sessions.rename',
    'dsh.sessions.resume',
    'dsh.sessions.search',
    'dsh.sessions.select',
    'dsh.sessions.stop',
    'dsh.sessions.toggleRoles',
    'dsh.setupRuntime',
    'dsh.showBoard',
    'dsh.showContextInspector',
    'dsh.stopAgent',
    'dsh.switchWorkspace',
    'dsh.sync.diagnostics'
  ]);

  await state.commands.get('dsh.newSession')();
  assert.match(state.messages.at(-1), /DSH: New Session/);

  await state.commands.get('dsh.openSettings')();
  assert.deepEqual(state.executed.at(-1), {
    id: 'workbench.action.openSettings',
    args: ['dsh']
  });

  await state.commands.get('dsh.setupRuntime')();
  assert.ok(
    state.messages.some((message) => /DSH: (выбран рантайм|рантайм не найден)/.test(message)),
    `Setup Runtime пересматривает окружение: ${JSON.stringify(state.messages)}`
  );

  assert.ok(state.output.some((line) => line.includes('demo-project')));
  assert.ok(context.subscriptions.length >= 10, 'подписки должны попадать в context.subscriptions');
});

test('активация: панель dsh.chat зарегистрирована', () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  const context = { subscriptions: [] };

  extension.activate(context);

  const provider = state.viewProviders.get('dsh.chat');
  assert.ok(provider, 'провайдер панели должен быть зарегистрирован');
  assert.equal(typeof provider.resolveWebviewView, 'function');
  assert.equal(typeof provider.dispose, 'function');
});

test('активация: DSH: Prune Workspaces чистит реестр по настройкам', async () => {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), 'dsh-prune-command-'))
  );

  try {
    // Старая запись (90+ дней) и файл-карантин не должны мешать GC.
    const oldId = '00000000000000aa';
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, `${oldId}.json`),
      JSON.stringify({
        version: 2,
        id: oldId,
        path: '/Users/victor/projects/old',
        name: 'old',
        remote: 'local',
        gitRemote: null,
        lastOpenedAt: '2020-01-01T00:00:00.000Z',
        lastSessionId: null,
        defaultModel: null,
        sandboxMode: null,
        approvalPolicy: null,
        contextSnapshot: null
      }),
      'utf8'
    );

    const { fake, state } = createFakeVscode({
      settings: {
        'dsh.workspace.registryPath': directory,
        'dsh.workspace.keepDays': 30
      }
    });
    const extension = loadExtensionWithFakeVscode(fake);
    extension.activate({ subscriptions: [] });

    await state.commands.get('dsh.pruneWorkspaces')();

    assert.equal(state.errors.length, 0);
    assert.match(state.messages.at(-1), /DSH: удалено записей реестра — 1/);
    assert.deepEqual(await readdir(directory), []);
    assert.ok(state.output.some((line) => line.includes(oldId)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('активация с папкой: рантайм подключает менеджер, чат, подтверждения и контекст', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-runtime-'));

  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    globalState: {
      get: () => undefined,
      update: async () => undefined
    }
  });
  const deadline = Date.now() + 8000;
  while (
    Date.now() < deadline &&
    !state.output.some((line) => line.includes('рантайм подключён'))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  await state.commands.get('dsh.newSession')();
  assert.ok(
    !state.messages.some((message) => /мост не подключён/.test(message)),
    'менеджер сессий подключён к командам'
  );

  await state.commands.get('dsh.showContextInspector')();
  assert.ok(
    state.messages.some((message) => /DSH контекст: файлов/.test(message)),
    'context pack доходит до UI'
  );

  await extension.deactivate();
  await rm(workspace, { recursive: true, force: true });
});

test('Sessions «+» открывает диалог New Session (#023), а не inputBox', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  await state.commands.get('dsh.sessions.create')();
  assert.ok(
    state.executed.some((item) => item.id === 'dsh.newSession'),
    'вызван dsh.newSession'
  );
  extension.deactivate();
});

test('активация: без открытой папки lifecycle не создаёт рантайм', () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.executablePath': 'dsh', 'dsh.profile': 'acp' }
  });
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  assert.equal(extension.getDshRuntime(), undefined);
  assert.equal(state.errors.length, 0);
  extension.deactivate();
});

test('#039: таймаут initialize — failed с действиями, статус-бар, повтор из UI', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-init-timeout-'));
  const previousDelay = process.env.FAKE_ACP_INIT_DELAY;
  const previousStderr = process.env.FAKE_ACP_INIT_STDERR;
  process.env.FAKE_ACP_INIT_DELAY = '60000';
  process.env.FAKE_ACP_INIT_STDERR = 'boot: тест таймаута initialize';
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      // Настраиваемый таймаут: 500 мс вместо жёстких 30 с (#039).
      'dsh.runtime.initializeTimeoutMs': 500,
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  // Диалог придерживаем, чтобы проверить failed-состояние до нажатия кнопки;
  // затем «Повторить» перезапускает рантайм, второй диалог — без ответа.
  let releaseDialog;
  state.errorGate = new Promise((resolve) => {
    releaseDialog = resolve;
  });
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      globalState: { get: () => undefined, update: async () => undefined }
    });
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && state.errors.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(state.errors.length > 0, 'ошибка запуска показана в UI');
    const message = state.errors[0];
    assert.match(message, /initialize/);
    assert.match(message, /initializeTimeoutMs=500/);
    assert.match(message, /cwd=/);
    assert.match(message, /boot: тест таймаута initialize/);
    assert.deepEqual(state.errorActions[0], ['Повторить', 'Открыть лог', 'Указать путь']);
    assert.match(state.statusBar.text, /failed/);
    assert.ok(
      state.output.some((line) => /DSH stderr:/.test(line)),
      'stderr процесса в логе'
    );

    // «Повторить» из диалога поднимает рантайм заново (тот же timeout).
    state.errorAction = 'Повторить';
    state.errorGate = undefined;
    releaseDialog();
    const retryDeadline = Date.now() + 10_000;
    while (
      Date.now() < retryDeadline &&
      (state.output.filter((line) => /ACP: запуск/.test(line)).length < 2 ||
        state.errors.length < 2)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(
      state.output.filter((line) => /ACP: запуск/.test(line)).length >= 2,
      'кнопка Повторить перезапускает рантайм'
    );
    assert.ok(state.errors.length >= 2, 'повторный таймаут снова показан пользователю');
    const failedDeadline = Date.now() + 5000;
    while (Date.now() < failedDeadline && !/failed/.test(state.statusBar.text)) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.match(state.statusBar.text, /failed/);
  } finally {
    releaseDialog?.();
    await extension.deactivate();
    if (previousDelay === undefined) {
      delete process.env.FAKE_ACP_INIT_DELAY;
    } else {
      process.env.FAKE_ACP_INIT_DELAY = previousDelay;
    }
    if (previousStderr === undefined) {
      delete process.env.FAKE_ACP_INIT_STDERR;
    } else {
      process.env.FAKE_ACP_INIT_STDERR = previousStderr;
    }
    await rm(workspace, { recursive: true, force: true });
  }
});

test('активация: рантайм #021 стартует из Extension Host, session.list/create, stop', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-runtime-'));
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp'
    }
  });
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && extension.getDshRuntime() === undefined) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const runtime = extension.getDshRuntime();
  assert.ok(runtime, 'рантайм активного lifecycle-воркспейса');
  assert.equal(runtime.state, 'running', runtime.diagnostics.message);
  assert.match(state.statusBar.text, /ACP 9\.9\.9/, 'версия ACP в статус-баре');

  const listed = await runtime.request('session.list', { workspaceId: 'ws' });
  assert.ok(Array.isArray(listed.sessions));
  const created = await runtime.request('session.create', { workspaceId: 'ws' });
  assert.match(created.sessionId, /sess-/);

  extension.deactivate();
  await rm(workspace, { recursive: true, force: true });
});

test('extension-lifecycle: A→B→A в grace не перезапускает процесс A', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const first = await mkdtemp(path.join(os.tmpdir(), 'dsh-switch-a-'));
  const second = await mkdtemp(path.join(os.tmpdir(), 'dsh-switch-b-'));
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.workspace.graceMinutes': 10
    }
  });
  state.workspaceFolders = [{ name: 'a', index: 0, uri: { fsPath: first } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  const waitFor = async (predicate, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !predicate()) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return predicate();
  };

  assert.ok(await waitFor(() => extension.getDshRuntime()?.state === 'running'));
  const runtimeA = extension.getDshRuntime();
  const pidA = runtimeA.processId;

  state.workspaceFolders = [{ name: 'b', index: 0, uri: { fsPath: second } }];
  for (const listener of state.changeListeners) {
    listener({ added: [], removed: [] });
  }
  assert.ok(
    await waitFor(
      () => extension.getDshRuntime() !== undefined && extension.getDshRuntime() !== runtimeA
    ),
    'активен B'
  );

  state.workspaceFolders = [{ name: 'a', index: 0, uri: { fsPath: first } }];
  for (const listener of state.changeListeners) {
    listener({ added: [], removed: [] });
  }
  assert.ok(await waitFor(() => extension.getDshRuntime() === runtimeA), 'A возобновлён');
  assert.equal(runtimeA.processId, pidA, 'процесс A не перезапускался в grace');
  assert.equal(runtimeA.state, 'running');

  await extension.deactivate();
  assert.equal(runtimeA.processId, undefined);
  await rm(first, { recursive: true, force: true });
  await rm(second, { recursive: true, force: true });
});

test('multi-root: primary из настройки виден в статус-баре и выбирается командой', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.primaryWorkspace': 'second' }
  });
  state.workspaceFolders = [
    { name: 'first', index: 0 },
    { name: 'second', index: 1 }
  ];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });
  assert.equal(state.statusBar.text, 'DSH · second · idle');

  state.quickPick = 'first';
  await state.commands.get('dsh.choosePrimaryWorkspace')();
  assert.equal(state.settings['dsh.primaryWorkspace'], 'first');
  assert.equal(state.statusBar.text, 'DSH · first · idle');
});

test('multi-root: primary из настройки доходит до resolveWorkspace (production path)', async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const first = await mkdtemp(path.join(os.tmpdir(), 'dsh-primary-first-'));
  const second = await mkdtemp(path.join(os.tmpdir(), 'dsh-primary-second-'));
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.primaryWorkspace': path.basename(second) }
  });
  state.workspaceFolders = [
    { name: path.basename(first), index: 0, uri: { fsPath: first } },
    { name: path.basename(second), index: 1, uri: { fsPath: second } }
  ];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.equal(state.statusBar.text, `DSH · ${path.basename(second)} · idle`);
  assert.ok(
    state.output.some(
      (line) => line.includes('primary') && line.includes(path.basename(second))
    ),
    'resolver выбрал primary из настройки'
  );
});

test('remote: отсутствие dsh показывает инструкцию, расширение не падает', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.executablePath': '/nonexistent/dsh-binary-xyz' }
  });
  fake.env.remoteName = 'ssh-remote';
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  const deadline = Date.now() + 3000;
  while (
    Date.now() < deadline &&
    !state.messages.some((message) => /Установите: npm i -g @deepseek-ai\/dsh/.test(message))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(
    state.messages.some((message) => /Установите: npm i -g @deepseek-ai\/dsh/.test(message)),
    'инструкция появилась'
  );
  assert.equal(state.errors.length, 0, 'расширение не падает');
});

test('#029: смена dsh.executablePath применяется после retry без reload', async () => {
  const fixture = path.resolve('tests/fixtures/fake-acp-runtime.mjs');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-sync-'));
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.executablePath': '/nonexistent/dsh-binary-xyz' }
  });
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({ subscriptions: [] });

  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !predicate()) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(predicate(), label);
  };
  try {
    await waitFor(() => /failed/.test(state.statusBar.text), 'мост упал без рантайма');

    state.settings['dsh.executablePath'] = fixture;
    await state.commands.get('dsh.setupRuntime')();
    await waitFor(
      () => state.output.some((line) => line.includes('рантайм подключён')),
      `мост поднялся с новым путём: ${state.statusBar.text}\n${state.output.slice(-15).join('\n')}`
    );
    assert.ok(
      state.output.some((line) => line.includes('ACP: запуск') && line.includes(fixture)),
      'новый executablePath применён после retry без reload'
    );
  } finally {
    await extension.deactivate();
    await rm(workspace, { recursive: true, force: true });
  }
});

test('активация: форма восстанавливает последнюю выбранную модель из globalState', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.defaultModel': 'deepseek-chat', 'dsh.models': ['custom-model'] }
  });
  const extension = loadExtensionWithFakeVscode(fake);
  const globalState = new Map([
    ['dsh.newSession.last', { preset: 'standard', model: 'custom-model', sandbox: 'read-only', approval: 'never' }]
  ]);
  const context = {
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: {
      get(key, fallback) {
        return globalState.has(key) ? globalState.get(key) : fallback;
      },
      async update(key, value) {
        globalState.set(key, value);
      }
    }
  };
  extension.activate(context);
  resolveChatView(state);
  extension.setSessionManager({
    state: { workspaceId: 'ws', sessionId: null, title: null, status: 'idle', turnId: null, updatedAt: '' },
    async create() {
      return { sessionId: 'sess-1' };
    },
    on() {
      return { dispose() {} };
    },
    async list() {
      return [];
    }
  });

  await state.commands.get('dsh.newSession')();
  await tick();
  const open = state.webviewMessages.find((message) => message.type === 'newSessionOpen');
  assert.equal(open.form.values.model, 'custom-model');
  assert.equal(open.form.values.sandbox, 'read-only');
  assert.equal(open.form.values.approval, 'never');
});

test('#041: диалог New Session получает список моделей рантайма', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-models-'));
  const previousModels = process.env.FAKE_ACP_MODELS;
  process.env.FAKE_ACP_MODELS = 'deepseek-chat,deepseek-flash';
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.defaultModel': 'deepseek-chat',
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'models', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
      globalState: { get: () => undefined, update: async () => undefined }
    });
    resolveChatView(state);
    const deadline = Date.now() + 8000;
    while (
      Date.now() < deadline &&
      !state.output.some((line) => line.includes('рантайм подключён'))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await state.commands.get('dsh.newSession')();
    await tick();
    const open = state.webviewMessages.find((message) => message.type === 'newSessionOpen');
    assert.ok(open, 'форма New Session открыта');
    assert.ok(open.form.models.includes('deepseek-flash'), 'модель рантайма в списке');
    assert.ok(open.form.models.includes('deepseek-chat'));
  } finally {
    await extension.deactivate();
    if (previousModels === undefined) {
      delete process.env.FAKE_ACP_MODELS;
    } else {
      process.env.FAKE_ACP_MODELS = previousModels;
    }
    await rm(workspace, { recursive: true, force: true });
  }
});

test('#041: шапка панели получает модель активной сессии из рантайма', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-activation-header-model-'));
  const previousModels = process.env.FAKE_ACP_MODELS;
  const previousModel = process.env.FAKE_ACP_MODEL;
  process.env.FAKE_ACP_MODELS = 'deepseek-chat,deepseek-flash';
  process.env.FAKE_ACP_MODEL = 'deepseek-flash';
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.defaultModel': 'deepseek-chat',
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'header-model', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
      globalState: { get: () => undefined, update: async () => undefined }
    });
    resolveChatView(state);
    const deadline = Date.now() + 8000;
    while (
      Date.now() < deadline &&
      !state.output.some((line) => line.includes('рантайм подключён'))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await state.webviewListeners.at(-1)({ kind: 'ready' });
    await tick();
    const panelState = state.webviewMessages
      .filter((message) => message.type === 'state')
      .at(-1);
    assert.ok(panelState, 'состояние панели отправлено');
    assert.equal(
      panelState.state.model,
      'deepseek-flash',
      'не глобальный dsh.defaultModel (deepseek-chat)'
    );
  } finally {
    await extension.deactivate();
    if (previousModels === undefined) {
      delete process.env.FAKE_ACP_MODELS;
    } else {
      process.env.FAKE_ACP_MODELS = previousModels;
    }
    if (previousModel === undefined) {
      delete process.env.FAKE_ACP_MODEL;
    } else {
      process.env.FAKE_ACP_MODEL = previousModel;
    }
    await rm(workspace, { recursive: true, force: true });
  }
});

test('инспектор контекста: реальные правила и Reload Context без рестарта', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-context-'));
  await writeFile(path.join(workspace, 'AGENTS.md'), '# Правила\nтест\n');
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'ctx', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    globalState: { get: () => undefined, update: async () => undefined }
  });

  const deadline = Date.now() + 8000;
  while (
    Date.now() < deadline &&
    !state.output.some((line) => line.includes('рантайм подключён'))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const provider = state.treeProviders?.get('dsh.context');
  assert.ok(provider, 'вью инспектора зарегистрировано');
  const roots = provider.getChildren();
  const rulesGroup = roots.find((node) => node.label?.startsWith('Правила'));
  assert.ok(rulesGroup, 'группа правил есть');
  const rules = provider.getChildren(rulesGroup);
  assert.ok(
    rules.some((node) => node.label === 'AGENTS.md'),
    'реальный источник правила AGENTS.md'
  );

  await state.commands.get('dsh.reloadContext')();
  assert.ok(
    state.messages.some((message) => /контекст перезагружен/.test(message)),
    'Reload Context обновил пак'
  );
  await extension.deactivate();
  await rm(workspace, { recursive: true, force: true });
});

test('настройки: settingsOpen с текущими значениями и settingsApply меняет настройку', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.sandboxMode': 'workspace-write', 'dsh.defaultModel': 'deepseek-v4' }
  });
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
  });
  resolveChatView(state);

  await state.commands.get('dsh.openSettings')();
  await tick();
  const open = state.webviewMessages.find((message) => message.type === 'settingsOpen');
  assert.ok(open, 'settingsOpen отправлен');
  assert.equal(open.values.sandboxMode, 'workspace-write');
  assert.equal(open.values.defaultModel, 'deepseek-v4');

  await state.webviewListeners.at(-1)({
    type: 'settingsApply',
    values: { sandboxMode: 'read-only', 'workspace.graceMinutes': 5 }
  });
  await tick();
  assert.equal(state.settings['dsh.sandboxMode'], 'read-only');
  assert.equal(state.settings['dsh.workspace.graceMinutes'], 5);
});


test('Kanban: панель читает карточки, колонки и клик открывает файл', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-ui-'));
  const tasks = path.join(workspace, '.kanban', 'tasks');
  await mkdir(tasks, { recursive: true });
  const card = path.join(tasks, '014.md');
  await writeFile(
    card,
    '---\nid: "014"\ntitle: "Kanban"\nstatus: todo\nowner: me\nbranch: task/014\nupdated: 2026-11-17T00:00:00Z\n---\nтело\n'
  );
  const { fake, state } = createFakeVscode();
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  state.kanbanFiles = [card];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    globalState: { get: () => undefined, update: async () => undefined }
  });

  const provider = state.treeProviders?.get('dsh.kanban');
  assert.ok(provider, 'view dsh.kanban зарегистрирован');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && provider.columns.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const columns = provider.getChildren();
  assert.equal(columns.length, 1);
  assert.match(columns[0].column.label, /Todo/);
  const cards = provider.getChildren(columns[0]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].card.id, '014');

  await state.commands.get('dsh.kanban.openCard')(card);
  assert.deepEqual(state.shownDocuments, [card], 'клик открыл файл карточки');
  await rm(workspace, { recursive: true, force: true });
});


test('Kanban: watcher с debounce обновляет колонки после изменения карточки', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-watch-'));
  const tasks = path.join(workspace, '.kanban', 'tasks');
  await mkdir(tasks, { recursive: true });
  const card = path.join(tasks, '014.md');
  const make = (status) =>
    `---\nid: "014"\ntitle: "Kanban"\nstatus: ${status}\nowner: me\nbranch: task/014\nupdated: 2026-11-17T00:00:00Z\n---\nтело\n`;
  await writeFile(card, make('todo'));
  const { fake, state } = createFakeVscode();
  state.workspaceFolders = [{ name: 'ws', index: 0, uri: { fsPath: workspace } }];
  state.kanbanFiles = [card];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    globalState: { get: () => undefined, update: async () => undefined }
  });

  const provider = state.treeProviders.get('dsh.kanban');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !provider.columns.some((c) => c.status === 'todo')) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(provider.columns.some((c) => c.status === 'todo'));
  assert.ok(state.watcherHandlers?.change, 'watcher подписан на изменения');

  await writeFile(card, make('in-progress'));
  state.watcherHandlers.change();
  const refreshDeadline = Date.now() + 3000;
  while (
    Date.now() < refreshDeadline &&
    !provider.columns.some((c) => c.status === 'in-progress')
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(
    provider.columns.some((c) => c.status === 'in-progress'),
    'после watcher-события колонки обновились'
  );
  await extension.deactivate();
  await rm(workspace, { recursive: true, force: true });
});

test('чат-панель: команда открывает одну WebviewPanel и не плодит вкладки', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: { get: () => undefined, update: async () => undefined }
  });
  await tick();
  await state.commands.get('dsh.openChat')();
  await tick();
  assert.equal(state.webviewPanels.length, 1);
  assert.equal(state.webviewPanels[0].viewType, 'dsh.chatEditor');
  assert.equal(state.webviewPanels[0].column, -2, 'чат открывается Beside (сплит)');
  await state.commands.get('dsh.openChat')();
  await tick();
  assert.equal(state.webviewPanels.length, 1, 'панель переиспользуется');
  assert.deepEqual(state.webviewPanels[0].revealArgs, [-2, false], 'reveal Beside, фокус чату');
  assert.ok(state.panelSerializers.has('dsh.chatEditor'), 'сериализатор зарегистрирован');
});

test('Kanban board: команда отдаёт колонки/статус плагина, install предлагает источник', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-activation-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.kanban.enabled': true }
  });
  state.workspaceFolders = [{ name: 'board', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
  });
  resolveChatView(state);

  await state.commands.get('dsh.kanban.openBoard')();
  await tick();
  const open = state.webviewMessages.find((message) => message.type === 'boardOpen');
  assert.ok(open, 'boardOpen отправлен');
  assert.equal(open.data.columns.length, 8);
  assert.equal(typeof open.data.plugin.installed, 'boolean');
  assert.match(open.data.plugin.installCommand, /dsh plugin --profile .+ add/);

  await state.webviewListeners.at(-1)({ type: 'boardInstall' });
  for (
    let i = 0;
    i < 20 && !state.messages.some((m) => /Склонировать наш GitHub-репозиторий/.test(m));
    i += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(
    state.messages.some((message) => /Склонировать наш GitHub-репозиторий/.test(message)),
    `кнопка Установить предлагает источник: ${JSON.stringify(state.messages)}`
  );
  await rm(workspace, { recursive: true, force: true });
});

test('#042: установка из локального пути проверяет package.json', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-install-'));
  const pluginDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-plugin-wrong-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  await writeFile(
    path.join(pluginDir, 'package.json'),
    JSON.stringify({ name: 'not-dsh-kanban' })
  );
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.kanban.enabled': true,
      'dsh.kanban.pluginPath': pluginDir
    }
  });
  state.workspaceFolders = [{ name: 'board', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
    });
    resolveChatView(state);
    await state.commands.get('dsh.kanban.openBoard')();
    await tick();
    await state.webviewListeners.at(-1)({ type: 'boardInstall' });
    for (let i = 0; i < 20 && state.errors.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(
      state.errors.some((message) => /package\.json name=not-dsh-kanban/.test(message)),
      `чужой пакет отклонён: ${JSON.stringify(state.errors)}`
    );
  } finally {
    await extension.deactivate();
    await rm(workspace, { recursive: true, force: true });
    await rm(pluginDir, { recursive: true, force: true });
  }
});

test('#042: ошибка установки показывается с «Копировать команду»', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-install-fail-'));
  const pluginDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-plugin-ok-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  await writeFile(
    path.join(pluginDir, 'package.json'),
    JSON.stringify({ name: 'dsh-kanban' })
  );
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.kanban.enabled': true,
      'dsh.kanban.pluginPath': pluginDir,
      'dsh.executablePath': path.join(pluginDir, 'missing-dsh'),
      'dsh.profile': 'acp'
    }
  });
  state.workspaceFolders = [{ name: 'board', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
    });
    resolveChatView(state);
    await state.commands.get('dsh.kanban.openBoard')();
    await tick();
    await state.webviewListeners.at(-1)({ type: 'boardInstall' });
    for (let i = 0; i < 30 && state.errors.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(state.errors.length > 0, `ошибка установки видна: ${JSON.stringify(state.errors)}`);
    assert.match(state.errors.at(-1), /DSH runtime не найден/);
    assert.deepEqual(state.errorActions.at(-1), ['Копировать команду', 'Открыть лог']);
  } finally {
    await extension.deactivate();
    await rm(workspace, { recursive: true, force: true });
    await rm(pluginDir, { recursive: true, force: true });
  }
});

test('#042: «Работать со встроенной доской» скрывает баннер навсегда', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-hide-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  const { fake, state } = createFakeVscode({ settings: { 'dsh.kanban.enabled': true } });
  state.workspaceFolders = [{ name: 'board', index: 0, uri: { fsPath: workspace } }];
  const workspaceState = new Map();
  const extension = loadExtensionWithFakeVscode(fake);
  try {
    extension.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
      workspaceState: {
        get(key, fallback) {
          return workspaceState.has(key) ? workspaceState.get(key) : fallback;
        },
        async update(key, value) {
          workspaceState.set(key, value);
        }
      }
    });
    resolveChatView(state);
    await state.commands.get('dsh.kanban.openBoard')();
    await tick();
    let open = state.webviewMessages.filter((message) => message.type === 'boardOpen').at(-1);
    assert.equal(open.data.plugin.bannerHidden, false);

    await state.webviewListeners.at(-1)({ type: 'boardHidePlugin' });
    await tick();
    assert.equal(workspaceState.get('dsh.kanban.pluginBannerHidden'), true);

    await state.commands.get('dsh.kanban.openBoard')();
    await tick();
    open = state.webviewMessages.filter((message) => message.type === 'boardOpen').at(-1);
    assert.equal(open.data.plugin.bannerHidden, true, 'баннер скрыт и в текущей сессии');

    // Перезапуск extension host: новый экземпляр читает workspaceState.
    await extension.deactivate();
    const restarted = loadExtensionWithFakeVscode(fake);
    restarted.activate({
      subscriptions: [],
      extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
      workspaceState: {
        get(key, fallback) {
          return workspaceState.has(key) ? workspaceState.get(key) : fallback;
        },
        async update(key, value) {
          workspaceState.set(key, value);
        }
      }
    });
    resolveChatView(state);
    await state.commands.get('dsh.kanban.openBoard')();
    await tick();
    open = state.webviewMessages.filter((message) => message.type === 'boardOpen').at(-1);
    assert.equal(open.data.plugin.bannerHidden, true, 'скрытие пережило перезапуск');
    await restarted.deactivate();
  } finally {
    await extension.deactivate().catch(() => undefined);
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Kanban board скрыта без .kanban/tasks или при выключенной настройке', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-empty-'));
  const { fake, state } = createFakeVscode({ settings: { 'dsh.kanban.enabled': true } });
  state.workspaceFolders = [{ name: 'empty', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
  });
  resolveChatView(state);
  await state.commands.get('dsh.kanban.openBoard')();
  await tick();
  assert.equal(
    state.webviewMessages.some((message) => message.type === 'boardOpen'),
    false,
    'без .kanban/tasks boardOpen не отправляется'
  );
  assert.ok(
    state.messages.some((message) => /нет \.kanban\/tasks или доска выключена/.test(message)),
    'понятное сообщение'
  );
  await rm(workspace, { recursive: true, force: true });
});

test('чат-панель: serializer восстанавливает сохранённую сессию', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
  });
  const resumed = [];
  extension.setSessionManager({
    state: { workspaceId: 'ws', sessionId: null, title: null, status: 'active', turnId: null, updatedAt: '' },
    async resume(sessionId) {
      resumed.push(sessionId);
      return { sessionId };
    },
    async list() {
      return [];
    },
    async create() {
      return { sessionId: 'sess-1' };
    },
    async pause() {
      return { sessionId: 'sess-1' };
    },
    on() {
      return { dispose() {} };
    }
  });
  await state.commands.get('dsh.openChat')();
  const serializer = state.panelSerializers.get('dsh.chatEditor');
  const panel = {
    viewType: 'dsh.chatEditor',
    title: '',
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: () => ({ dispose() {} })
    },
    onDidDispose: () => ({ dispose() {} }),
    dispose() {},
    reveal() {}
  };
  await serializer.deserializeWebviewPanel(panel, { sessionId: 'sess-restored' });
  await tick();
  assert.deepEqual(resumed, ['sess-restored'], 'resume сохранённой сессии');
});

test('чат-панель: serializer до появления SessionManager откладывает resume', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' }
  });
  await state.commands.get('dsh.openChat')();
  const serializer = state.panelSerializers.get('dsh.chatEditor');
  const panel = {
    viewType: 'dsh.chatEditor',
    title: '',
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: () => ({ dispose() {} })
    },
    onDidDispose: () => ({ dispose() {} }),
    dispose() {},
    reveal() {}
  };
  await serializer.deserializeWebviewPanel(panel, { sessionId: 'sess-late' });
  await tick();

  const resumed = [];
  extension.setSessionManager({
    state: { workspaceId: 'ws', sessionId: null, title: null, status: 'active', turnId: null, updatedAt: '' },
    async resume(sessionId) {
      resumed.push(sessionId);
      return { sessionId };
    },
    async list() {
      return [];
    },
    async create() {
      return { sessionId: 'sess-late' };
    },
    async pause() {
      return { sessionId: 'sess-late' };
    },
    on() {
      return { dispose() {} };
    }
  });
  for (let i = 0; i < 20 && resumed.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(resumed, ['sess-late'], 'resume после появления manager');
});

test('большая панель получает boardOpen при showBoard', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-board-panel-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  const globalState = new Map();
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.kanban.enabled': true }
  });
  state.workspaceFolders = [{ name: 'panel', index: 0, uri: { fsPath: workspace } }];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: {
      get(key, fallback) {
        return globalState.has(key) ? globalState.get(key) : fallback;
      },
      async update(key, value) {
        globalState.set(key, value);
      }
    }
  });
  await state.commands.get('dsh.openChat')();
  const panel = state.webviewPanels.at(-1);
  assert.ok(panel, 'панель открыта');
  const listener = panel.webview.listener;
  if (typeof listener === 'function') {
    await listener({ type: 'ready' });
  }
  await state.commands.get('dsh.showBoard')();
  for (let i = 0; i < 20 && !(state.panelMessages ?? []).some((m) => m.type === 'boardOpen'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(
    (state.panelMessages ?? []).some((message) => message.type === 'boardOpen'),
    'boardOpen доставлен в большую панель'
  );
  assert.equal(
    globalState.get(`dsh.chat.panelTab:${workspace}`),
    'board',
    'activeTab=board сохранён'
  );
  await rm(workspace, { recursive: true, force: true });
});

test('ожидающая роль карточка получает наряд после подключения рантайма', async () => {
  const { mkdtemp, mkdir, writeFile, readFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-startup-'));
  await mkdir(path.join(workspace, '.kanban', 'tasks'), { recursive: true });
  await writeFile(
    path.join(workspace, '.kanban', 'tasks', '007.md'),
    '---\nid: "007"\ntitle: "Waiting"\nstatus: "testing"\nowner: "worker"\nupdated: 2026-11-23T10:00:00Z\n---\n'
  );
  await writeFile(
    path.join(workspace, '.kanban', '.watcher-roles.json'),
    JSON.stringify({ verifier: 'session-verifier', reviewer: 'session-reviewer' })
  );
  const { fake, state } = createFakeVscode({
    settings: {
      'dsh.executablePath': path.resolve('tests/fixtures/fake-acp-runtime.mjs'),
      'dsh.profile': 'acp',
      'dsh.workspace.graceMinutes': 0
    }
  });
  state.workspaceFolders = [{ name: 'startup', index: 0, uri: { fsPath: workspace } }];
  // Fake vscode findFiles должен видеть карточку.
  fake.workspace.findFiles = async () => [
    { fsPath: path.join(workspace, '.kanban', 'tasks', '007.md') }
  ];
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: { get: () => undefined, update: async () => undefined }
  });

  const deadline = Date.now() + 8000;
  let saved = null;
  while (Date.now() < deadline) {
    try {
      saved = JSON.parse(
        await readFile(path.join(workspace, '.kanban', '.watcher-state.json'), 'utf8')
      );
      if (Object.keys(saved).some((key) => key.startsWith('007:testing:'))) break;
    } catch {
      saved = null;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(saved, 'состояние диспетчера записано');
  assert.ok(
    Object.keys(saved).some((key) => key.startsWith('007:testing:')),
    `ключ наряда testing: ${JSON.stringify(saved)}`
  );
  assert.ok(
    state.output.some((line) => /dispatcher: нарядов 1/.test(line)),
    'диспетчер сработал после подключения рантайма'
  );
  await extension.deactivate();
});

test('#040: Sessions — команды поиска и переключателя ролей сохраняют состояние', async () => {
  const { fake, state } = createFakeVscode({
    settings: { 'dsh.sessions.filter': 'mine' }
  });
  const workspaceState = new Map();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    workspaceState: {
      get(key, fallback) {
        return workspaceState.has(key) ? workspaceState.get(key) : fallback;
      },
      async update(key, value) {
        workspaceState.set(key, value);
      }
    }
  });

  assert.ok(state.commands.has('dsh.sessions.search'), 'команда поиска зарегистрирована');
  assert.ok(
    state.commands.has('dsh.sessions.toggleRoles'),
    'переключатель сессий ролей зарегистрирован'
  );

  await state.commands.get('dsh.sessions.toggleRoles')();
  await tick();
  assert.equal(state.settings['dsh.sessions.filter'], 'all', 'роли показаны');

  await state.commands.get('dsh.sessions.toggleRoles')();
  await tick();
  assert.equal(state.settings['dsh.sessions.filter'], 'mine', 'роли снова скрыты');

  state.inputValue = 'worker';
  await state.commands.get('dsh.sessions.search')();
  await tick();
  assert.equal(workspaceState.get('dsh.sessions.query'), 'worker', 'поиск запомнен');

  state.inputValue = '';
  await state.commands.get('dsh.sessions.search')();
  await tick();
  assert.equal(workspaceState.get('dsh.sessions.query'), '', 'пустой ввод сбрасывает поиск');

  assert.ok(
    state.executed.some(
      (item) => item.id === 'setContext' && item.args[0] === 'dsh.sessions.filter'
    ),
    'контекст фильтра выставлен для меню'
  );

  await extension.deactivate();
});

test('sessions-панель: команда отдаёт DTO с активной сессией', async () => {
  const { fake, state } = createFakeVscode();
  const extension = loadExtensionWithFakeVscode(fake);
  extension.activate({
    subscriptions: [],
    extensionUri: { path: '/ext', fsPath: '/ext', toString: () => 'file:///ext' },
    globalState: { get: () => undefined, update: async () => undefined }
  });
  resolveChatView(state);
  extension.setSessionManager({
    state: { workspaceId: 'ws', sessionId: 'sess-1', title: null, status: 'active', turnId: null, updatedAt: '' },
    async list() {
      return [
        { id: 'sess-1', workspaceId: 'ws', title: 'Первая', updatedAt: '2026-11-17T10:00:00Z' },
        { id: 'sess-2', workspaceId: 'ws', title: 'Вторая', updatedAt: '2026-11-17T09:00:00Z' }
      ];
    },
    async create() {
      return { sessionId: 'sess-2' };
    },
    async resume() {
      return { sessionId: 'sess-2' };
    },
    async pause() {
      return { sessionId: 'sess-2' };
    },
    on() {
      return { dispose() {} };
    }
  });

  await state.commands.get('dsh.sessions.openPanel')();
  await tick();
  const message = state.webviewMessages.find((entry) => entry.type === 'sessionsOpen');
  assert.ok(message, 'sessionsOpen отправлен');
  assert.equal(message.group.sessions.length, 2);
  assert.equal(message.group.activeId, 'sess-1');
  assert.equal(message.group.sessions.find((s) => s.id === 'sess-1').active, true);
});
