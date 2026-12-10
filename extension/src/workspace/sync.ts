/**
 * Синхронизация воркспейса с DSH (§16.4, #030): состояние для статус-бара,
 * диагностика и правила read-only для занятых приложением сессий.
 *
 * Модуль без `vscode`: файловые/процессные проверки — порты, поэтому состояния
 * и lock-переходы проверяются в Node (`tests/workspace-sync.test.mjs`).
 */

import path from 'node:path';

import { encodeWorkspacePath } from '../sessions/store';

export type WorkspaceSyncState = 'synced' | 'standalone' | 'offline' | 'locked';

export interface WorkspaceSyncInput {
  /** Рантайм доступен (bundled/setting/PATH/profile/npx). */
  readonly runtimeAvailable: boolean;
  readonly runtimeSource?: string | undefined;
  readonly runtimeVersion?: string | undefined;
  /** Приложение DSH установлено. */
  readonly appInstalled: boolean;
  /** Открытая папка есть в воркспейсах приложения. */
  readonly appWorkspace: boolean;
  /** Сколько сессий воркспейса читается из хранилища. */
  readonly storedSessionCount: number;
  /** Активная сессия занята приложением (session.lock). */
  readonly activeLocked: boolean;
  /** Каталог хранилища сессий воркспейса. */
  readonly storagePath: string;
}

export interface WorkspaceSyncSnapshot extends WorkspaceSyncInput {
  readonly state: WorkspaceSyncState;
}

/** Каталог сессий воркспейса: `~/.dsh/sessions/<encoded-cwd>`. */
export function workspaceStoragePath(homeDirectory: string, workspacePath: string): string {
  return path.join(
    homeDirectory.replace(/[\\/]+$/, ''),
    '.dsh',
    'sessions',
    encodeWorkspacePath(workspacePath)
  );
}

/**
 * §16.1/§16.4: locked важнее всего (read-only), затем app+workspace (synced),
 * затем свой рантайм (standalone), иначе offline.
 */
export function resolveWorkspaceSync(input: WorkspaceSyncInput): WorkspaceSyncSnapshot {
  let state: WorkspaceSyncState;
  if (input.activeLocked) {
    state = 'locked';
  } else if (input.appInstalled && input.appWorkspace) {
    state = 'synced';
  } else if (input.runtimeAvailable) {
    state = 'standalone';
  } else {
    state = 'offline';
  }
  return { ...input, state };
}

/** Короткий текст индикатора: `DSH · synced with app` и т.п. */
export function syncStatusText(state: WorkspaceSyncState): string {
  switch (state) {
    case 'synced':
      return 'DSH · synced with app';
    case 'standalone':
      return 'DSH · standalone';
    case 'locked':
      return 'DSH · locked · read-only';
    default:
      return 'DSH · offline';
  }
}

/** Подробная диагностика по клику: источник, версия, хранилище. */
export function syncDiagnostics(snapshot: WorkspaceSyncSnapshot): string {
  const lines = [
    `Состояние: ${snapshot.state}`,
    `Приложение DSH: ${snapshot.appInstalled ? 'установлено' : 'не найдено'}`,
    `Папка в воркспейсах приложения: ${snapshot.appWorkspace ? 'да' : 'нет'}`,
    `Рантайм: ${snapshot.runtimeAvailable ? (snapshot.runtimeSource ?? 'доступен') : 'недоступен'}`,
    `Версия рантайма: ${snapshot.runtimeVersion ?? 'неизвестна'}`,
    `Хранилище сессий: ${snapshot.storagePath} (${String(snapshot.storedSessionCount)} сессий)`,
    ...(snapshot.activeLocked
      ? ['Активная сессия занята приложением DSH — запись запрещена, доступна read-only история.']
      : [])
  ];
  return lines.join('\n');
}

/** Уведомление только при реальной смене состояния (без спама на старте). */
export function syncStateChanged(
  previous: WorkspaceSyncState | undefined,
  next: WorkspaceSyncState
): boolean {
  return previous !== undefined && previous !== next;
}

export interface DshAppInfo {
  readonly installed: boolean;
  readonly workspaces: readonly string[];
}

export interface DshAppDetectPorts {
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly localAppData?: string | undefined;
  /** Существует ли путь (на macOS `.app` — каталог, поэтому не isFile). */
  readonly exists: (filePath: string) => Promise<boolean>;
  readonly readDir: (directory: string) => Promise<readonly string[]>;
  readonly readFile: (filePath: string) => Promise<string>;
}

/** Установленные приложения/исполняемые файлы DSH на macOS/Windows/Linux. */
export function appCandidates(ports: Pick<DshAppDetectPorts, 'platform' | 'localAppData'>): string[] {
  const candidates = ['/Applications/DeepSeek Harness.app', '/Applications/DSH.app'];
  if (ports.platform === 'win32' && ports.localAppData !== undefined) {
    candidates.push(`${ports.localAppData}/Programs/DeepSeek Harness/DSH.exe`);
  }
  if (ports.platform === 'linux') {
    candidates.push('/opt/deepseek-harness/dsh');
  }
  return candidates;
}

/** Приложение установлено? Какие папки знает (`~/.dsh/workspaces/*.json`). */
export async function detectDshApp(ports: DshAppDetectPorts): Promise<DshAppInfo> {
  let installed = false;
  for (const candidate of appCandidates(ports)) {
    if (await ports.exists(candidate)) {
      installed = true;
      break;
    }
  }
  if (!installed) {
    return { installed: false, workspaces: [] };
  }
  const directory = `${ports.homeDirectory.replace(/[\\/]+$/, '')}/.dsh/workspaces`;
  try {
    const entries = await ports.readDir(directory);
    const workspaces: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) {
        continue;
      }
      try {
        const parsed = JSON.parse(await ports.readFile(`${directory}/${entry}`)) as {
          path?: unknown;
        };
        if (typeof parsed.path === 'string' && parsed.path !== '') {
          workspaces.push(parsed.path.replace(/[\\/]+$/, ''));
        }
      } catch {
        // битый файл реестра игнорируем
      }
    }
    return { installed: true, workspaces };
  } catch {
    return { installed: true, workspaces: [] };
  }
}

/** Папка входит в воркспейсы приложения (канонический путь без хвостового /). */
export function appKnowsWorkspace(
  workspaces: readonly string[],
  workspacePath: string | undefined
): boolean {
  if (workspacePath === undefined) {
    return false;
  }
  const normalized = workspacePath.replace(/[\\/]+$/, '');
  return workspaces.some((workspace) => workspace.replace(/[\\/]+$/, '') === normalized);
}

/** Человекочитаемая подпись состояния для уведомлений/панели. */
export function syncStateLabel(state: WorkspaceSyncState): string {
  switch (state) {
    case 'synced':
      return 'синхронизировано с приложением';
    case 'standalone':
      return 'свой рантайм';
    case 'locked':
      return 'сессия занята приложением (read-only)';
    default:
      return 'офлайн — доступны только сохранённые сессии';
  }
}

/**
 * Read-only правило: занятую сессию нельзя resume/писать; допустима только
 * история. Возвращает объяснение для UI или null, если можно писать.
 */
export function lockedSessionMessage(locked: boolean): string | null {
  return locked
    ? 'Сессия занята приложением DSH — запись запрещена; доступна read-only история. Закройте её в DSH, чтобы продолжить здесь.'
    : null;
}
