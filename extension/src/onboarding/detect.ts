/**
 * Детект окружения DSH (§16.1–16.2, #029): приложение, CLI, bundled-рантайм,
 * профили и npx. Порты файловой системы/процессов — тесты на моках.
 */

export type RuntimeSource = 'setting' | 'bundled' | 'path' | 'profile' | 'npx' | 'none';

export type OnboardingScenario =
  | 'app+workspace'
  | 'app'
  | 'cli'
  | 'bundled'
  | 'missing'
  | 'offline';

export interface RuntimeCandidate {
  readonly source: RuntimeSource;
  readonly command: string;
  readonly version?: string | undefined;
  readonly reason?: string | undefined;
}

export interface OnboardingState {
  readonly scenario: OnboardingScenario;
  readonly runtime: RuntimeCandidate | null;
  readonly appInstalled: boolean;
  readonly appWorkspace: boolean;
  /** Кандидаты в порядке §16.2 и причины отказа — для диагностики. */
  readonly candidates: readonly RuntimeCandidate[];
  readonly diagnostics: readonly string[];
}

export interface DetectPorts {
  readonly settingPath?: string | undefined;
  readonly bundledPath?: string | undefined;
  readonly profile?: string | undefined;
  readonly pinnedVersion: string;
  readonly homeDirectory: string;
  readonly workspacePath: string;
  readonly isFile: (filePath: string) => Promise<boolean> | boolean;
  readonly which: (name: string) => Promise<string | null> | string | null;
  /** Приложение DSH: установлено? Список воркспейсов приложения. */
  readonly app?: {
    readonly installed: boolean;
    readonly workspaces?: readonly string[] | undefined;
  };
}

function insideWorkspace(list: readonly string[] | undefined, workspacePath: string): boolean {
  if (list === undefined) {
    return false;
  }
  const normalized = workspacePath.replace(/\/+$/, '');
  return list.some((item) => item.replace(/\/+$/, '') === normalized);
}

/** Порядок §16.2: setting → bundled → PATH → profile → npx. */
export async function detectEnvironment(ports: DetectPorts): Promise<OnboardingState> {
  const candidates: RuntimeCandidate[] = [];
  const diagnostics: string[] = [];
  const appInstalled = ports.app?.installed === true;
  const appWorkspace = appInstalled && insideWorkspace(ports.app?.workspaces, ports.workspacePath);

  const setting = ports.settingPath?.trim();
  if (setting !== undefined && setting !== '') {
    // Дефолт настройки — голое имя `dsh`: ищем его в PATH. Явный путь/другое
    // имя — договор без fallback (не найден → missing).
    const looksLikePath =
      setting.includes('/') || setting.includes('\\') || setting.startsWith('.');
    let resolved: string | undefined;
    if (looksLikePath) {
      if (await ports.isFile(setting)) {
        resolved = setting;
      }
    } else {
      const fromPath = await ports.which(setting);
      if (fromPath !== null && fromPath.trim() !== '') {
        resolved = fromPath.trim();
      }
    }
    if (resolved !== undefined) {
      candidates.push({ source: 'setting', command: resolved });
      diagnostics.push(`setting: ${setting} → ${resolved}`);
    } else if (setting === 'dsh') {
      // Дефолт не задаёт путь явно: bundled/PATH/profile остаются кандидатами.
      candidates.push({
        source: 'setting',
        command: setting,
        reason: 'dsh из настройки не найден в PATH (дефолт, fallback разрешён)'
      });
      diagnostics.push('setting: dsh (дефолт) не найден в PATH — ищем bundled/PATH/profile');
    } else {
      candidates.push({
        source: 'setting',
        command: setting,
        reason: 'dsh.executablePath задан, но не найден (fallback запрещён)'
      });
      diagnostics.push(`setting: ${setting} — не найден, fallback запрещён`);
      return {
        scenario: 'missing',
        runtime: null,
        appInstalled,
        appWorkspace,
        candidates,
        diagnostics
      };
    }
  }

  const bundled = ports.bundledPath ?? `${ports.homeDirectory}/.dsh/runtime/bin/dsh`;
  if (await ports.isFile(bundled)) {
    candidates.push({ source: 'bundled', command: bundled });
    diagnostics.push(`bundled: ${bundled}`);
  } else {
    candidates.push({ source: 'bundled', command: bundled, reason: 'рантайм расширения не установлен' });
    diagnostics.push(`bundled: ${bundled} — не установлен`);
  }

  const fromPath = await ports.which('dsh');
  if (fromPath !== null && fromPath.trim() !== '') {
    candidates.push({ source: 'path', command: fromPath.trim() });
    diagnostics.push(`PATH: ${fromPath.trim()}`);
  } else {
    candidates.push({ source: 'path', command: 'dsh', reason: 'не найден в PATH' });
    diagnostics.push('PATH: dsh не найден');
  }

  const profileBinary = `${ports.homeDirectory}/.dsh/profiles/${ports.profile ?? 'acp'}/node_modules/.bin/dsh`;
  if (await ports.isFile(profileBinary)) {
    candidates.push({ source: 'profile', command: profileBinary });
    diagnostics.push(`profile: ${profileBinary}`);
  } else {
    candidates.push({ source: 'profile', command: profileBinary, reason: 'профиль не установлен' });
    diagnostics.push(`profile: ${profileBinary} — нет`);
  }

  candidates.push({
    source: 'npx',
    command: `npx @deepseek-ai/dsh@${ports.pinnedVersion}`,
    reason: 'fallback через npx'
  });
  diagnostics.push(`npx: pinned ${ports.pinnedVersion}`);

  // npx — только fallback в диагностике; §16.1 «ни приложения, ни CLI» требует
  // онбординга, а не тихого запуска через npx.
  const runtime =
    candidates.find((candidate) => candidate.source !== 'npx' && candidate.reason === undefined) ??
    null;
  const scenario: OnboardingScenario = runtime === null
    ? appInstalled
      ? 'offline'
      : 'missing'
    : runtime.source === 'setting'
      ? appWorkspace
        ? 'app+workspace'
        : appInstalled
          ? 'app'
          : 'cli'
      : runtime.source === 'bundled'
        ? 'bundled'
        : appWorkspace
          ? 'app+workspace'
          : appInstalled
            ? 'app'
            : 'cli';

  return { scenario, runtime, appInstalled, appWorkspace, candidates, diagnostics };
}

/** Есть ли рантайм (иначе онбординг/read-only). */
export function needsOnboarding(state: OnboardingState): boolean {
  return state.runtime === null || state.runtime.source === 'none';
}
