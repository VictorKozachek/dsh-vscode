/** Статус плагина `dsh-kanban` в профиле рантайма (#036). Read-only. */

import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface KanbanPluginStatus {
  readonly installed: boolean;
  readonly profile: string;
  /** Точная команда установки для кнопки «Установить». */
  readonly installCommand: string;
  readonly reason?: string | undefined;
}

export interface KanbanPluginPorts {
  readonly homeDirectory: string;
  readonly profile: string;
  /** Что добавляет `dsh plugin add` (локальный путь/пакет) — для команды в UI. */
  readonly installTarget?: string | undefined;
  readonly readFile?: ((filePath: string) => Promise<string>) | undefined;
  readonly isFile?: ((filePath: string) => Promise<boolean>) | undefined;
}

/** Наш GitHub-репозиторий плагина (пока npm-пакет не опубликован). */
export const KANBAN_PLUGIN_REPOSITORY = 'https://github.com/VictorKozachek/dsh-kanban.git';
/** Имя пакета плагина (совпадает в репозитории и в профиле). */
export const KANBAN_PLUGIN_NAME = 'dsh-kanban';
/** Чужой npm-пакет с тем же именем: устанавливать нельзя (уточнение 10.12). */
export const FOREIGN_KANBAN_PACKAGES: readonly string[] = [
  'dsh-kanban',
  '@deepseek-ai/dsh-kanban'
];
export const DEFAULT_INSTALL_TIMEOUT_MS = 120_000;

/**
 * Экранирование аргумента для показа/копирования команды (shell-safe).
 * Сам процесс запускается через `execFile` с массивом args — без shell.
 */
export function quoteCommandArg(value: string): string {
  if (value === '') {
    return "''";
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Команда установки для UI/копирования: `dsh plugin --profile p add <target>`. */
export function buildKanbanInstallCommand(profile: string, target: string): string {
  return `dsh plugin --profile ${quoteCommandArg(profile)} add ${quoteCommandArg(target)}`;
}

/** `~/plugins/x` → абсолютный путь; остальные пути нормализуются. */
export function expandUserPath(value: string, homeDirectory = os.homedir()): string {
  const trimmed = value.trim();
  if (trimmed === '~') {
    return homeDirectory;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDirectory, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

/** Источник установки плагина. */
export type KanbanInstallSource = 'path' | 'github' | 'package';

/** План установки (или необходимости клонировать репозиторий). */
export interface KanbanInstallPlan {
  readonly source: KanbanInstallSource;
  readonly label: string;
  /** Что передаётся в `dsh plugin add`. */
  readonly target: string;
  /** Каталог пакета на диске (для проверки package.json), если есть. */
  readonly packageDir?: string | undefined;
  readonly command: string;
  /** План требует `git clone` перед установкой. */
  readonly needsClone?: boolean | undefined;
}

export type KanbanInstallPlanResult =
  | { readonly kind: 'ready'; readonly plan: KanbanInstallPlan }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly command?: string | undefined;
    };

export interface ResolveKanbanPlanInput {
  readonly profile: string;
  readonly homeDirectory: string;
  /** `dsh.kanban.pluginPath` — локальный путь к каталогу пакета. */
  readonly pluginPath?: string | undefined;
  /** `dsh.kanban.pluginPackage` — имя опубликованного пакета. */
  readonly pluginPackage?: string | undefined;
  /** `globalStorageUri/plugins` — куда клонировать GitHub-репозиторий. */
  readonly pluginsDirectory: string;
}

/**
 * Выбирает источник установки (#042, уточнение 10.12): локальный путь →
 * опубликованный пользователем пакет → предложение склонировать наш GitHub.
 */
export function resolveKanbanInstallPlan(input: ResolveKanbanPlanInput): KanbanInstallPlanResult {
  const pluginPath = input.pluginPath?.trim() ?? '';
  if (pluginPath !== '') {
    const absolute = expandUserPath(pluginPath, input.homeDirectory);
    return {
      kind: 'ready',
      plan: {
        source: 'path',
        label: 'локальный путь',
        target: absolute,
        packageDir: absolute,
        command: buildKanbanInstallCommand(input.profile, absolute)
      }
    };
  }
  const pluginPackage = input.pluginPackage?.trim() ?? '';
  if (pluginPackage !== '') {
    const command = buildKanbanInstallCommand(input.profile, pluginPackage);
    if (FOREIGN_KANBAN_PACKAGES.includes(pluginPackage)) {
      return {
        kind: 'error',
        command,
        message:
          `npm-пакет ${pluginPackage} — чужой (не наш). ` +
          'Укажите dsh.kanban.pluginPath (локальный путь к dsh-kanban) ' +
          'или оставьте пусто, чтобы клонировать наш GitHub-репозиторий.'
      };
    }
    return {
      kind: 'ready',
      plan: {
        source: 'package',
        label: 'npm-пакет',
        target: pluginPackage,
        command
      }
    };
  }
  const cloneRoot = path.join(input.pluginsDirectory, KANBAN_PLUGIN_NAME);
  const packageDir = path.join(cloneRoot, KANBAN_PLUGIN_NAME);
  return {
    kind: 'ready',
    plan: {
      source: 'github',
      label: 'GitHub',
      target: packageDir,
      packageDir,
      needsClone: true,
      command: buildKanbanInstallCommand(input.profile, packageDir)
    }
  };
}

/** Проверка `package.json` канбан-плагина перед установкой (#042). */
export interface KanbanPackageVerification {
  readonly ok: boolean;
  readonly name?: string | undefined;
  readonly repository?: string | undefined;
  readonly reason?: string | undefined;
}

function isOurRepository(value: string): boolean {
  return /github\.com[:/]VictorKozachek\/dsh-kanban(?:\.git)?/i.test(value);
}

/**
 * Проверяет имя пакета и владельца репозитория. Локальный пакет может не
 * содержать `repository` — тогда допускаем его (пользователь сам указал путь),
 * но причина/предупреждение возвращается для лога. Чужой repository — отказ.
 */
export function verifyKanbanPackageJson(
  raw: string,
  options: { readonly gitRemote?: string | null | undefined } = {}
): KanbanPackageVerification {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (error) {
    return {
      ok: false,
      reason: `package.json не разобран: ${error instanceof Error ? error.message : String(error)}`
    };
  }
  const name = typeof parsed['name'] === 'string' ? parsed['name'].trim() : '';
  if (name !== KANBAN_PLUGIN_NAME) {
    return {
      ok: false,
      ...(name === '' ? {} : { name }),
      reason: `package.json name=${name === '' ? '?' : name}, ожидался ${KANBAN_PLUGIN_NAME}`
    };
  }
  const rawRepository = parsed['repository'];
  const repository =
    typeof rawRepository === 'string'
      ? rawRepository
      : typeof rawRepository === 'object' &&
          rawRepository !== null &&
          typeof (rawRepository as { url?: unknown }).url === 'string'
        ? (rawRepository as { url: string }).url
        : undefined;
  if (repository !== undefined && repository.trim() !== '' && !isOurRepository(repository)) {
    return {
      ok: false,
      name,
      repository,
      reason: `repository ${repository} не наш (ожидался VictorKozachek/dsh-kanban)`
    };
  }
  const remote = options.gitRemote;
  if (
    (repository === undefined || repository.trim() === '') &&
    remote !== undefined &&
    remote !== null &&
    remote.trim() !== '' &&
    !isOurRepository(remote)
  ) {
    return {
      ok: false,
      name,
      reason: `git remote ${remote} не наш (ожидался VictorKozachek/dsh-kanban)`
    };
  }
  return {
    ok: true,
    name,
    ...(repository === undefined ? {} : { repository }),
    ...(repository === undefined
      ? { reason: 'repository в package.json не указан — проверено только имя' }
      : {})
  };
}

/** Запуск команды сбора/установки (порт для тестов). */
export interface KanbanRunCommandOptions {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly cwd?: string | undefined;
  readonly onOutput?: ((chunk: string) => void) | undefined;
}

export interface KanbanRunResult {
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string | undefined;
}

export type KanbanRunCommand = (options: KanbanRunCommandOptions) => Promise<KanbanRunResult>;

/** `execFile` без shell: timeout, вывод потоком в Output канал. */
export function runKanbanCommand(options: KanbanRunCommandOptions): Promise<KanbanRunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = execFile(
      options.executable,
      [...options.args],
      {
        env: options.env,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        timeout: options.timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      },
      (error, out, err) => {
        stdout = out ?? stdout;
        stderr = err ?? stderr;
        const failure = error as
          | (NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals })
          | null;
        const timedOut =
          failure !== null &&
          (failure.killed === true ||
            failure.signal === 'SIGTERM' ||
            failure.code === 'ETIMEDOUT');
        const signal = failure?.signal ?? null;
        resolve({
          ok: error === null,
          timedOut,
          code: typeof failure?.code === 'number' ? failure.code : null,
          signal,
          stdout,
          stderr,
          ...(error === null ? {} : { error: error.message })
        });
      }
    );
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString();
      stdout += text;
      options.onOutput?.(text);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString();
      stderr += text;
      options.onOutput?.(text);
    });
  });
}

export interface KanbanInstallRequest {
  readonly profile: string;
  readonly target: string;
  readonly executable: string;
  /** Префикс для npx-запуска (`--yes @deepseek-ai/dsh`). */
  readonly prefixArgs?: readonly string[] | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number | undefined;
  readonly cwd?: string | undefined;
  readonly run?: KanbanRunCommand | undefined;
  readonly onOutput?: ((chunk: string) => void) | undefined;
}

export interface KanbanInstallResult {
  readonly ok: boolean;
  readonly command: string;
  readonly timedOut: boolean;
  readonly output: string;
  readonly error?: string | undefined;
}

/** Устанавливает плагин: `dsh plugin --profile <p> add <target>`. */
export async function installKanbanPlugin(
  request: KanbanInstallRequest
): Promise<KanbanInstallResult> {
  const command = [
    request.executable,
    ...(request.prefixArgs ?? []),
    'plugin',
    '--profile',
    request.profile,
    'add',
    request.target
  ]
    .map(quoteCommandArg)
    .join(' ');
  request.onOutput?.(`$ ${command}\n`);
  const result = await (request.run ?? runKanbanCommand)({
    executable: request.executable,
    args: [
      ...(request.prefixArgs ?? []),
      'plugin',
      '--profile',
      request.profile,
      'add',
      request.target
    ],
    env: request.env,
    timeoutMs: request.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
    ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
    ...(request.onOutput === undefined ? {} : { onOutput: request.onOutput })
  });
  const output = [result.stdout, result.stderr].filter((part) => part !== '').join('\n');
  return {
    ok: result.ok && !result.timedOut,
    command,
    timedOut: result.timedOut,
    output,
    ...(result.error === undefined ? {} : { error: result.error })
  };
}

export interface KanbanCloneRequest {
  /** Куда клонировать (каталог репозитория; внутри будет `dsh-kanban/`). */
  readonly cloneRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number | undefined;
  readonly run?: KanbanRunCommand | undefined;
  readonly onOutput?: ((chunk: string) => void) | undefined;
}

/** Клонирует наш GitHub-репозиторий (если каталога ещё нет). */
export async function cloneKanbanRepository(
  request: KanbanCloneRequest
): Promise<{ readonly ok: boolean; readonly output: string; readonly error?: string | undefined }> {
  const packageDir = path.join(request.cloneRoot, KANBAN_PLUGIN_NAME);
  const packageJson = path.join(packageDir, 'package.json');
  try {
    await readFile(packageJson, 'utf8');
    return { ok: true, output: `уже склонировано: ${packageDir}` };
  } catch {
    // клонируем ниже
  }
  await mkdir(path.dirname(request.cloneRoot), { recursive: true });
  const args = ['clone', '--depth', '1', KANBAN_PLUGIN_REPOSITORY, request.cloneRoot];
  request.onOutput?.(`$ git ${args.map(quoteCommandArg).join(' ')}\n`);
  const result = await (request.run ?? runKanbanCommand)({
    executable: 'git',
    args,
    env: request.env,
    timeoutMs: request.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
    ...(request.onOutput === undefined ? {} : { onOutput: request.onOutput })
  });
  const output = [result.stdout, result.stderr].filter((part) => part !== '').join('\n');
  if (!result.ok || result.timedOut) {
    return {
      ok: false,
      output,
      error: result.timedOut ? 'git clone не уложился в таймаут' : (result.error ?? 'git clone завершился ошибкой')
    };
  }
  try {
    await readFile(packageJson, 'utf8');
  } catch {
    return {
      ok: false,
      output,
      error: `в репозитории нет ${KANBAN_PLUGIN_NAME}/package.json`
    };
  }
  return { ok: true, output };
}

/** Ищет `dsh-kanban` в package.json профиля (зависимости/плагины). */
export async function detectKanbanPlugin(ports: KanbanPluginPorts): Promise<KanbanPluginStatus> {
  const profilePath = path.join(ports.homeDirectory, '.dsh', 'profiles', ports.profile);
  const packagePath = path.join(profilePath, 'package.json');
  const installCommand = buildKanbanInstallCommand(
    ports.profile,
    ports.installTarget ?? '<путь к dsh-kanban>'
  );
  const read = ports.readFile ?? ((filePath: string) => readFile(filePath, 'utf8'));
  const isFile =
    ports.isFile ??
    ((filePath: string) =>
      readFile(filePath).then(
        () => true,
        () => false
      ));
  if (!(await isFile(packagePath))) {
    return {
      installed: false,
      profile: ports.profile,
      installCommand,
      reason: `профиль ${ports.profile} не установлен`
    };
  }
  try {
    const parsed = JSON.parse(await read(packagePath)) as Record<string, unknown>;
    const names = new Set<string>();
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const group = parsed[key];
      if (typeof group === 'object' && group !== null) {
        for (const name of Object.keys(group)) {
          names.add(name);
        }
      }
    }
    for (const key of ['plugins', 'dshPlugins', 'bundles']) {
      const plugins = parsed[key];
      if (!Array.isArray(plugins)) {
        continue;
      }
      for (const plugin of plugins) {
        if (typeof plugin === 'string') {
          names.add(plugin);
        } else if (
          typeof plugin === 'object' &&
          plugin !== null &&
          typeof (plugin as { name?: unknown }).name === 'string'
        ) {
          names.add((plugin as { name: string }).name);
        }
      }
    }
    // Реальные профили DSH держат bundle в dsh.profile.bundles.
    const dsh = parsed['dsh'];
    if (typeof dsh === 'object' && dsh !== null) {
      const profile = (dsh as { profile?: unknown }).profile;
      if (typeof profile === 'object' && profile !== null) {
        for (const key of ['bundles', 'plugins', 'dshPlugins']) {
          const list = (profile as Record<string, unknown>)[key];
          if (!Array.isArray(list)) {
            continue;
          }
          for (const plugin of list) {
            if (typeof plugin === 'string') {
              names.add(plugin);
            } else if (
              typeof plugin === 'object' &&
              plugin !== null &&
              typeof (plugin as { name?: unknown }).name === 'string'
            ) {
              names.add((plugin as { name: string }).name);
            }
          }
        }
      }
    }
    const installed = [...names].some((name) => name.includes('dsh-kanban'));
    return {
      installed,
      profile: ports.profile,
      installCommand,
      ...(installed ? {} : { reason: 'в профиле нет dsh-kanban' })
    };
  } catch (error) {
    return {
      installed: false,
      profile: ports.profile,
      installCommand,
      reason: `package.json не разобран: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}
