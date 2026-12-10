/**
 * Онбординг (§16.3, #029): показ выбора при missing, установка (порт #028),
 * «Указать путь», повторный детект по `DSH: Setup Runtime`.
 */

import { needsOnboarding, type OnboardingState } from './detect';

export interface OnboardingUiPort {
  /** Показать приветствие; вернуть выбранное действие. */
  ask(
    state: OnboardingState
  ): Promise<'install' | 'path' | 'docs' | 'retry' | 'dismiss'>;
  askPath(): Promise<string | undefined>;
  showProgress(message: string): void;
  showError(message: string): void;
  showInfo(message: string): void;
}

export interface OnboardingPorts {
  readonly detect: () => Promise<OnboardingState>;
  readonly ui: OnboardingUiPort;
  /** Установка pinned-рантайма в globalStorage (#028); возвращает путь. */
  readonly installRuntime: () => Promise<string>;
  /** Сохранить `dsh.executablePath`. */
  readonly saveExecutablePath: (value: string) => Promise<void>;
  /** Перезапустить ACP-мост с новым выбором (без reload окна). */
  readonly restartRuntime?: (() => Promise<void> | void) | undefined;
  readonly openDocs: () => Promise<void>;
  readonly log: (line: string) => void;
}

export class OnboardingController {
  readonly #ports: OnboardingPorts;
  #state: OnboardingState | null = null;

  constructor(ports: OnboardingPorts) {
    this.#ports = ports;
  }

  get state(): OnboardingState | null {
    return this.#state;
  }

  /** Детект; при missing — онбординг. Возвращает актуальное состояние. */
  async ensure(): Promise<OnboardingState> {
    const state = await this.#ports.detect();
    this.#state = state;
    this.#ports.log(`онбординг: сценарий ${state.scenario}`);
    for (const line of state.diagnostics) {
      this.#ports.log(`онбординг: ${line}`);
    }
    if (!needsOnboarding(state)) {
      this.#ports.log(
        `онбординг: выбран ${state.runtime?.source ?? 'none'} ${state.runtime?.command ?? ''}`
      );
      return state;
    }
    return this.#onboard(state);
  }

  /** `DSH: Setup Runtime` — пересмотреть выбор без перезапуска IDE. */
  async rerun(): Promise<OnboardingState> {
    this.#ports.log('онбординг: повторный детект (DSH: Setup Runtime)');
    return this.ensure();
  }

  async #finish(state: OnboardingState): Promise<OnboardingState> {
    try {
      await this.#ports.restartRuntime?.();
    } catch (error) {
      this.#ports.log(
        `онбординг: не удалось перезапустить рантайм — ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return state;
  }

  async #onboard(initial: OnboardingState): Promise<OnboardingState> {
    let state = initial;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const action = await this.#ports.ui.ask(state);
      switch (action) {
        case 'install': {
          try {
            this.#ports.ui.showProgress('Установка DSH runtime…');
            const installed = await this.#ports.installRuntime();
            this.#ports.ui.showInfo(`DSH runtime установлен: ${installed}`);
            state = await this.#ports.detect();
            this.#state = state;
            if (!needsOnboarding(state)) {
              return await this.#finish(state);
            }
          } catch (error) {
            this.#ports.ui.showError(
              `Не удалось установить DSH runtime: ${error instanceof Error ? error.message : String(error)}`
            );
          }
          break;
        }
        case 'path': {
          const picked = await this.#ports.ui.askPath();
          if (picked !== undefined && picked.trim() !== '') {
            await this.#ports.saveExecutablePath(picked.trim());
            state = await this.#ports.detect();
            this.#state = state;
            if (!needsOnboarding(state)) {
              return await this.#finish(state);
            }
          }
          break;
        }
        case 'docs': {
          await this.#ports.openDocs();
          break;
        }
        case 'retry': {
          state = await this.#ports.detect();
          this.#state = state;
          if (!needsOnboarding(state)) {
            return await this.#finish(state);
          }
          break;
        }
        default:
          return state;
      }
    }
    return state;
  }
}
