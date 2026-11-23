/**
 * Размещение DSH в Secondary Sidebar (#033).
 *
 * VS Code 1.147 не даёт расширению программно перенести view-контейнер вправо:
 * `workbench.action.moveView` открывает QuickPick и игнорирует аргумент,
 * `moveFocusedView` требует id view и затем всё равно спрашивает место,
 * `moveViewToSecondarySideBar` не существует. Поэтому команда «Открыть справа»
 * делает только фокус на DSH и показывает честную инструкцию — пользователь
 * один раз перетаскивает контейнер, VS Code запоминает позицию.
 */

export const LAYOUT_HINT_KEY = 'dsh.layout.rightHintShown';
export const DSH_CONTAINER_ID = 'workbench.view.extension.dsh';

export type MoveResult = 'manual';

export interface LayoutPorts {
  readonly executeCommand: (command: string, ...args: unknown[]) => Promise<unknown> | unknown;
  readonly showInformationMessage: (
    message: string,
    ...actions: string[]
  ) => PromiseLike<string | undefined> | string | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

const MANUAL_INSTRUCTION =
  'Перетащите иконку DSH из левой панели в правую (Secondary Sidebar) — дерево файлов останется слева. VS Code запомнит положение.';

/** Команда «DSH: Открыть справа»: фокус + инструкция (без ложного переноса). */
export async function moveDshToRight(ports: LayoutPorts): Promise<MoveResult> {
  ports.log?.('layout: программный перенос view в Secondary Sidebar недоступен — инструкция');
  await ports.showInformationMessage(
    `DSH не умеет перемещать контейнер программно. ${MANUAL_INSTRUCTION}`,
    'Понятно'
  );
  return 'manual';
}

/** Фокус на контейнере DSH (клик по DSH в activity bar). */
export async function focusDsh(ports: LayoutPorts): Promise<void> {
  try {
    await ports.executeCommand(DSH_CONTAINER_ID);
  } catch (error) {
    ports.log?.(
      `layout: фокус DSH недоступен (${error instanceof Error ? error.message : String(error)})`
    );
  }
}

export interface LayoutHintStorage {
  readonly get: (key: string) => boolean | undefined;
  readonly set: (key: string, value: boolean) => Promise<void> | void;
}

/** Одноразовая подсказка про правую панель. */
export async function showLayoutHint(
  ports: LayoutPorts,
  storage: LayoutHintStorage
): Promise<'shown' | 'skipped'> {
  if (storage.get(LAYOUT_HINT_KEY) === true) {
    return 'skipped';
  }
  const answer = await ports.showInformationMessage(
    'DSH можно перенести в правую панель — дерево файлов и остальной VS Code останутся слева.',
    'Как?',
    'Больше не показывать'
  );
  await storage.set(LAYOUT_HINT_KEY, true);
  if (answer === 'Как?') {
    await moveDshToRight(ports);
  }
  return 'shown';
}
