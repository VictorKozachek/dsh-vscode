/**
 * Поиск рантайма DSH (#021).
 *
 * Порядок: `dsh.executablePath` → `dsh` в PATH → профиль
 * `~/.dsh/profiles/<profile>/node_modules/.bin/dsh` → `npx @deepseek-ai/dsh`.
 * Модуль не зависит от `vscode`: проверки файловой системы и `which` —
 * порты, поэтому порядок и диагностика проверяются в Node
 * (`tests/runtime-discovery.test.mjs`).
 */

import path from 'node:path';

/** Откуда взят исполняемый файл. */
export type RuntimeSource = 'bundled' | 'setting' | 'path' | 'profile' | 'npx';

/** Команда запуска ACP-профиля DSH. */
export interface RuntimeLaunchCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly source: RuntimeSource;
  /** Человекочитаемый путь для статуса. */
  readonly displayPath: string;
}

/** Результат поиска. */
export interface RuntimeDiscoveryResult {
  readonly status: 'found' | 'missing';
  readonly command?: RuntimeLaunchCommand | undefined;
  /** Понятная инструкция для экрана «рантайм не найден». */
  readonly instructions: string;
  /** Что пробовали — для лога/диагностики. */
  readonly attempts: readonly string[];
}

/** Профиль DSH, через который расширение общается с рантаймом (ACP stdio). */
export const DEFAULT_DSH_PROFILE = 'acp';

/** Инструкция по установке. */
export const RUNTIME_INSTALL_INSTRUCTIONS = [
  'DSH runtime не найден.',
  'Установите: npm i -g @deepseek-ai/dsh',
  'или укажите путь к исполняемому файлу в настройке dsh.executablePath.',
  'Профиль ACP создаётся при первом запуске: dsh --profile acp --help'
].join('\n');

/** Настройки поиска. */
export interface RuntimeDiscoveryOptions {
  /** Bundled-рантайм расширения (`globalStorage/runtime/lib/bin.js`) — первый. */
  readonly bundledPath?: string | undefined;
  /** `dsh.executablePath`; если задан и не найден — это ошибка, без fallback. */
  readonly executablePath?: string | undefined;
  /** `dsh.profile`, по умолчанию `acp`. */
  readonly profile?: string | undefined;
  readonly homeDirectory: string;
  /** Проверка, что путь существует и это файл. */
  readonly isFile?: ((filePath: string) => Promise<boolean>) | undefined;
  /** Аналог `which dsh`; `null` — не найден. */
  readonly which?: ((name: string) => Promise<string | null>) | undefined;
  /** Разрешить fallback на `npx` (по умолчанию да). */
  readonly allowNpxFallback?: boolean | undefined;
  /** Версия пакета для `npx`, если известна. */
  readonly packageVersion?: string | undefined;
  /** Ожидаемая версия рантайма; несовпадение — кандидат отклоняется. */
  readonly expectedVersion?: string | undefined;
  /** `dsh --version` для проверки совместимости. */
  readonly probeVersion?: ((command: string) => Promise<string | undefined>) | undefined;
}

/** Ищет рантайм по цепочке кандидатов. */
export async function discoverRuntime(
  options: RuntimeDiscoveryOptions
): Promise<RuntimeDiscoveryResult> {
  const profile = options.profile ?? DEFAULT_DSH_PROFILE;
  const attempts: string[] = [];
  const isFile =
    options.isFile ??
    (async (filePath: string): Promise<boolean> => {
      try {
        const { stat } = await import('node:fs/promises');
        return (await stat(filePath)).isFile();
      } catch {
        return false;
      }
    });
  const which =
    options.which ??
    (async (name: string): Promise<string | null> => {
      try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const { stdout } = await promisify(execFile)('which', [name]);
        return stdout.trim() === '' ? null : stdout.trim();
      } catch {
        return null;
      }
    });

  const checkVersion = async (
    source: RuntimeSource,
    command: string
  ): Promise<string | undefined> => {
    if (options.expectedVersion === undefined || options.probeVersion === undefined) {
      return undefined;
    }
    const version = await options.probeVersion(command);
    if (version === undefined) {
      attempts.push(`${source}: версия не определена`);
      return undefined;
    }
    if (version !== options.expectedVersion) {
      attempts.push(`${source}: версия ${version}, ожидается ${options.expectedVersion}`);
      return version;
    }
    return version;
  };

  // 0. Явный не-дефолтный dsh.executablePath — договор пользователя: он
  // закрепляет путь/версию и не должен молча проигрывать bundled (§16.2).
  const explicitRaw = options.executablePath?.trim();
  const explicitCustom =
    explicitRaw !== undefined && explicitRaw !== '' && explicitRaw !== 'dsh';
  if (explicitRaw !== undefined && explicitCustom) {
    const looksLikePath = explicitRaw.includes('/') || explicitRaw.includes('\\');
    let resolved: string | undefined;
    if (looksLikePath) {
      if (await isFile(explicitRaw)) {
        resolved = explicitRaw;
      }
    } else {
      const foundInPath = await which(explicitRaw);
      if (foundInPath !== null) {
        resolved = foundInPath;
      }
    }
    if (resolved === undefined) {
      attempts.push(`setting: ${explicitRaw} не найден (fallback запрещён)`);
      return {
        status: 'missing',
        instructions: `DSH runtime не найден по dsh.executablePath: ${explicitRaw}.\n${RUNTIME_INSTALL_INSTRUCTIONS}`,
        attempts
      };
    }
    const version = await checkVersion('setting', resolved);
    if (
      version === undefined ||
      options.expectedVersion === undefined ||
      version === options.expectedVersion
    ) {
      return found(attempts, {
        command: resolved,
        args: ['--profile', profile],
        source: 'setting',
        displayPath: looksLikePath ? explicitRaw : `${explicitRaw} (${resolved})`
      });
    }
    attempts.push(`setting: версия ${version} несовместима`);
    return {
      status: 'missing',
      instructions: `DSH из dsh.executablePath имеет версию ${version}, ожидается ${options.expectedVersion}.\nУкажите другой путь в dsh.executablePath или обновите рантайм.`,
      attempts
    };
  }

  // 1. Bundled-рантайм расширения (самодостаточный VSIX, #028).
  const bundled = options.bundledPath?.trim();
  if (bundled !== undefined && bundled !== '') {
    if (await isFile(bundled)) {
      const version = await checkVersion('bundled', bundled);
      if (
        version === undefined ||
        options.expectedVersion === undefined ||
        version === options.expectedVersion
      ) {
        return found(attempts, {
          command: bundled,
          args: ['--profile', profile],
          source: 'bundled',
          displayPath: `bundled ${bundled}${version === undefined ? '' : ` (v${version})`}`
        });
      }
      attempts.push(`bundled: несовместимая версия ${version}`);
    } else {
      attempts.push(`bundled: ${bundled} (не найден)`);
    }
  }

  // 2. Явная настройка. Голое имя ищем в PATH, путь — как файл.
  const explicit = options.executablePath?.trim();
  if (explicit !== undefined && explicit !== '') {
    // Голое имя (`dsh`, дефолт настройки) ищем через PATH; путь — как файл.
    const looksLikePath = explicit.includes('/') || explicit.includes('\\');
    if (!looksLikePath) {
      const fromSettingPath = await which(explicit);
      if (fromSettingPath !== null) {
        const version = await checkVersion('setting', fromSettingPath);
        if (
          version === undefined ||
          options.expectedVersion === undefined ||
          version === options.expectedVersion
        ) {
          return found(attempts, {
            command: fromSettingPath,
            args: ['--profile', profile],
            source: 'setting',
            displayPath: `${explicit} (${fromSettingPath})`
          });
        }
        attempts.push(`setting: версия ${version} несовместима`);
        return {
          status: 'missing',
          instructions: `DSH из dsh.executablePath имеет версию ${version}, ожидается ${options.expectedVersion}.
Укажите другой путь в dsh.executablePath или обновите рантайм.`,
          attempts
        };
      }
      attempts.push(`dsh.executablePath: ${explicit} не найден в PATH`);
      if (explicit !== 'dsh') {
        return {
          status: 'missing',
          instructions: `DSH runtime не найден по dsh.executablePath: ${explicit}.\n${RUNTIME_INSTALL_INSTRUCTIONS}`,
          attempts
        };
      }
      // Дефолт `dsh` — не договор: продолжаем к bundled/PATH/профилю/npx,
      // как onboarding/detect.ts (#029); иначе профиль и npx недостижимы.
      attempts.push('setting: dsh (дефолт) не найден — продолжаем поиск профиля/npx');
    }
    if (looksLikePath && (await isFile(explicit))) {
      const version = await checkVersion('setting', explicit);
      if (
        version === undefined ||
        options.expectedVersion === undefined ||
        version === options.expectedVersion
      ) {
        return found(attempts, {
          command: explicit,
          args: ['--profile', profile],
          source: 'setting',
          displayPath: explicit
        });
      }
      attempts.push(`setting: версия ${version} несовместима`);
      return {
        status: 'missing',
        instructions: `DSH из dsh.executablePath имеет версию ${version}, ожидается ${options.expectedVersion}.
Укажите другой путь в dsh.executablePath или обновите рантайм.`,
        attempts
      };
    }
    if (looksLikePath) {
      attempts.push(`dsh.executablePath: ${explicit} (не найден)`);
      // Явный путь — договор: молча уходить на другой бинарь нельзя.
      return {
        status: 'missing',
        instructions: `DSH runtime не найден по dsh.executablePath: ${explicit}.\n${RUNTIME_INSTALL_INSTRUCTIONS}`,
        attempts
      };
    }
  }

  const fromPath = await which('dsh');
  if (fromPath !== null) {
    const version = await checkVersion('path', fromPath);
    if (
      version === undefined ||
      options.expectedVersion === undefined ||
      version === options.expectedVersion
    ) {
      return found(attempts, {
        command: fromPath,
        args: ['--profile', profile],
        source: 'path',
        displayPath: fromPath
      });
    }
    attempts.push(`PATH: dsh ${version} несовместим`);
  }
  attempts.push('PATH: dsh не найден');

  const profileBinary = path.join(
    options.homeDirectory,
    '.dsh',
    'profiles',
    profile,
    'node_modules',
    '.bin',
    'dsh'
  );
  if (await isFile(profileBinary)) {
    const version = await checkVersion('profile', profileBinary);
    if (
      version === undefined ||
      options.expectedVersion === undefined ||
      version === options.expectedVersion
    ) {
      return found(attempts, {
        command: profileBinary,
        args: ['--profile', profile],
        source: 'profile',
        displayPath: profileBinary
      });
    }
    attempts.push(`профиль: dsh ${version} несовместим`);
  }
  attempts.push(`профиль: ${profileBinary} (не найден)`);

  if (options.allowNpxFallback !== false) {
    const packageSpec =
      options.packageVersion === undefined
        ? '@deepseek-ai/dsh'
        : `@deepseek-ai/dsh@${options.packageVersion}`;
    return found(attempts, {
      command: 'npx',
      args: ['--yes', packageSpec, '--profile', profile],
      source: 'npx',
      displayPath: `npx ${packageSpec}`
    });
  }

  attempts.push('npx fallback отключён');
  return { status: 'missing', instructions: RUNTIME_INSTALL_INSTRUCTIONS, attempts };
}

function found(
  attempts: readonly string[],
  command: RuntimeLaunchCommand
): RuntimeDiscoveryResult {
  return { status: 'found', command, instructions: '', attempts };
}

/** Вырезает токены/креденшелы из строки лога (URL `?token=`, `Bearer …`). */
export function redactSecrets(line: string): string {
  return line
    .replace(/([?&](?:token|access_token|api_key|key|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/g, '$1[redacted]')
    .replace(/(\/\/)[^/@\s]+@/g, '$1');
}
