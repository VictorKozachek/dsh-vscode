/**
 * VS Code-интеграция lifecycle воркспейса (#011).
 *
 * Слушает `onDidChangeWorkspaceFolders`, резолвит воркспейс (#002), поднимает
 * рантайм (DshBridge + SessionManager + ContextLoader), переключает сессии с
 * grace period и обновляет статус-бар. Сама машина состояний — в `lifecycle.ts`.
 */

import * as vscode from 'vscode';

import {
  initializeTimeoutMsFromConfig,
  type AcpRuntimeOptions,
  type RuntimeProgress,
  type RuntimeState
} from '../runtime/acpRuntime';
import type { DiffEditorPort } from '../diff/diffController';
import type { ChatPanelStateDto, ExtensionMessage } from '../views/chatHtml';
import type { TerminalSession } from '../terminal/terminalBridge';
import type { DiagnosticsReport } from '../diagnostics/collector';
import { WorkspaceRegistry } from './registry';
import { resolveWorkspace, type WorkspaceFolderInput } from './resolver';
import { DshWorkspaceRuntime } from './dshRuntime';
import {
  WorkspaceLifecycle,
  graceMsFromMinutes,
  type LifecycleState
} from './lifecycle';

/** Рантайм, отданный хосту для проводки чата/подтверждений/диффов. */
export interface WorkspaceRuntimeHandle {
  readonly runtime: DshWorkspaceRuntime;
}

/** Опции подключения lifecycle к расширению. */
export interface WorkspaceLifecycleHostOptions {
  readonly context: vscode.ExtensionContext;
  readonly log: (line: string) => void;
  /** Обновление статус-бара при смене состояния. */
  readonly onStatus?:
    | ((state: LifecycleState, workspaceId: string | null) => void)
    | undefined;
  /** Отдать/забрать компоненты активного воркспейса (#011). */
  readonly onRuntimeChange?: ((handle: WorkspaceRuntimeHandle | null) => void) | undefined;
  /** Сообщение в WebView (чат, approval-карточки). */
  readonly postMessage?: ((message: ExtensionMessage) => Promise<void> | void) | undefined;
  /** Состояние шапки панели для обновления модели при смене сессии (#041). */
  readonly panelState?: (() => Omit<ChatPanelStateDto, 'status'>) | undefined;
  /** Фабрика diff-редактора (#010) — в проде `VscodeDiffEditor`. */
  readonly createDiffEditor?: (() => DiffEditorPort) | undefined;
  /** Bundled-рантайм VSIX (#028), первый кандидат discovery. */
  readonly bundledRuntimePath?: string | undefined;
  /** Подмена опций ACP-рантайма — интеграционные тесты. */
  readonly runtimeOptions?: Partial<AcpRuntimeOptions> | undefined;
  /** Состояние ACP-рантайма активного воркспейса (статус-бар #021). */
  readonly onRuntimeState?:
    | ((state: RuntimeState, runtime?: DshWorkspaceRuntime) => void)
    | undefined;
  /** Прогресс запуска рантайма (#039): статус-бар показывает «запуск… N с». */
  readonly onRuntimeProgress?: ((progress: RuntimeProgress) => void) | undefined;
  /** Фабрика терминала (#015). */
  readonly createTerminalSession?:
    | ((input: { readonly cwd: string | undefined; readonly name: string }) => TerminalSession)
    | undefined;
  /** Сбор диагностики (#015). */
  readonly collectDiagnostics?: (() => DiagnosticsReport) | undefined;
}

/** Disposable lifecycle + асинхронная остановка (ждёт мост). */
export interface WorkspaceLifecycleHandle extends vscode.Disposable {
  disposeAsync(): Promise<void>;
  /** Повторный запуск рантайма активного воркспейса (#039, кнопка «Повторить»). */
  retry(): Promise<void>;
}

/** Папки VS Code → входы резолвера (#002); неполные папки пропускаются. */
function folderInputs(): WorkspaceFolderInput[] {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return folders
    .map((folder) => ({
      uri: { fsPath: folder.uri?.fsPath ?? '' },
      name: folder.name,
      index: folder.index
    }))
    .filter((folder) => folder.uri.fsPath !== '');
}

/** Настройки реестра из конфигурации. */
function registryFromConfiguration(): WorkspaceRegistry {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const registryPath = configuration.get<string>('workspace.registryPath');
  const keepDays = configuration.get<number>('workspace.keepDays');
  const options: { registryDir?: string; keepDays?: number } = {};
  if (typeof registryPath === 'string' && registryPath.trim() !== '') {
    options.registryDir = registryPath;
  }
  if (typeof keepDays === 'number' && Number.isFinite(keepDays)) {
    options.keepDays = keepDays;
  }
  return new WorkspaceRegistry(options);
}

/**
 * Подключает lifecycle к расширению: активация на старте, debounce смены папок,
 * пауза старой сессии, восстановление новой, статус-бар.
 */
export function registerWorkspaceLifecycle(
  options: WorkspaceLifecycleHostOptions
): WorkspaceLifecycleHandle {
  const configuration = vscode.workspace.getConfiguration('dsh');
  const graceMs = graceMsFromMinutes(configuration.get<number>('workspace.graceMinutes'));
  const sandboxMode = configuration.get<string>('sandboxMode');
  const approvalPolicy = configuration.get<string>('approvalPolicy');
  const defaultModel = configuration.get<string>('defaultModel');
  // #039: таймаут initialize больше не жёсткие 30 с; настройка проверяется
  // (0/мусор → дефолт 90 с), чтобы конфиг не превращал запуск в вечное ожидание.
  const initializeTimeoutMs = initializeTimeoutMsFromConfig(
    configuration.get<number>('runtime.initializeTimeoutMs')
  );
  const registry = registryFromConfiguration();
  const runtimes = new Map<string, DshWorkspaceRuntime>();
  let disposed = false;

  const lifecycle: WorkspaceLifecycle = new WorkspaceLifecycle({
    createRuntime: async (folder) => {
      // Настройки читаются при создании рантайма, а не при регистрации:
      // «Указать путь»/Setup Runtime применяются после retry без reload.
      const live = vscode.workspace.getConfiguration('dsh');
      const executablePath = live.get<string>('executablePath');
      const profile = live.get<string>('profile') ?? 'acp';
      const created = new DshWorkspaceRuntime({
        folder,
        memento: options.context.workspaceState as never,
        registry,
        sandboxMode,
        executablePath,
        ...(options.bundledRuntimePath === undefined
          ? {}
          : { bundledRuntimePath: options.bundledRuntimePath }),
        profile,
        homeDirectory: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
        ...(defaultModel === undefined ? {} : { defaultModel }),
        approvalPolicy,
        initializeTimeoutMs,
        ...(options.onRuntimeProgress === undefined
          ? {}
          : { onRuntimeProgress: options.onRuntimeProgress }),
        log: options.log,
        post: (message) => options.postMessage?.(message),
        ...(options.panelState === undefined ? {} : { panelState: options.panelState }),
        ...(options.createDiffEditor === undefined
          ? {}
          : { createDiffEditor: options.createDiffEditor }),
        ...(options.runtimeOptions === undefined
          ? {}
          : { runtimeOptions: options.runtimeOptions }),
        ...(options.onRuntimeState === undefined
          ? {}
          : { onStateChanged: (state) => options.onRuntimeState?.(state, created) }),
        ...(options.createTerminalSession === undefined
          ? {}
          : { createTerminalSession: options.createTerminalSession }),
        ...(options.collectDiagnostics === undefined
          ? {}
          : { collectDiagnostics: options.collectDiagnostics }),
        // События неактивного воркспейса отбрасываются (#011).
        isActive: () => lifecycle?.acceptsEvent(folder.id) ?? false
      });
      runtimes.set(folder.id, created);
      return created;
    },
    graceMs,
    logger: options.log,
    onStateChanged: (state, workspaceId) => {
      options.onStatus?.(state, workspaceId);
    },
    onActiveChanged: (workspaceId) => {
      options.onStatus?.(lifecycle?.state ?? 'paused', workspaceId);
      const runtime = workspaceId === null ? undefined : runtimes.get(workspaceId);
      options.onRuntimeChange?.(runtime === undefined ? null : { runtime });
    }
  });

  const refresh = async (): Promise<void> => {
    try {
      const resolved = await resolveWorkspace(folderInputs(), {
        remoteName: vscode.env?.remoteName
      });
      lifecycle?.handleWorkspaceFolders(
        resolved === null ? [] : [{ id: resolved.id, path: resolved.path }]
      );
    } catch (error) {
      // Не оставляем старый воркспейс активным при ошибке резолва: пауза.
      options.log(
        `lifecycle: не удалось определить воркспейс: ${error instanceof Error ? error.message : String(error)}`
      );
      await lifecycle?.deactivate();
      options.onStatus?.('paused', null);
      options.onRuntimeChange?.(null);
    }
  };

  const listener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    if (!disposed) {
      void refresh();
    }
  });

  // Стартовая активация: если папка уже открыта, контекст и сессия поднимутся.
  void refresh();

  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopping !== undefined) {
      return stopping;
    }
    disposed = true;
    listener.dispose();
    stopping = (async () => {
      await lifecycle?.dispose();
      for (const runtime of runtimes.values()) {
        await runtime.dispose();
      }
      runtimes.clear();
      options.onRuntimeChange?.(null);
    })();
    return stopping;
  };

  return {
    dispose(): void {
      // Синхронный Disposable VS Code: запускаем остановку; disposeAsync()
      // (deactivate) дождётся того же промиса.
      void stop();
    },
    disposeAsync(): Promise<void> {
      return stop();
    },
    async retry(): Promise<void> {
      if (disposed) {
        return;
      }
      if (lifecycle.activeRuntime !== undefined) {
        await lifecycle.retryActive();
        return;
      }
      // Рантайм уже закрыт lifecycle после ошибки активации — поднимаем
      // воркспейс заново тем же резолвом, что и на старте.
      const resolved = await resolveWorkspace(folderInputs(), {
        remoteName: vscode.env?.remoteName
      });
      if (resolved === null) {
        return;
      }
      await lifecycle.activate({ id: resolved.id, path: resolved.path });
    }
  };
}
