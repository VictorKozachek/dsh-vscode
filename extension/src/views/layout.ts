/**
 * Размещение DSH в Secondary Sidebar (#033). VS Code не даёт расширению
 * объявить контейнер сразу справа, поэтому пробуем известные workbench-команды,
 * а при неудаче показываем инструкцию «перетащите DSH вправо».
 */

export const LAYOUT_HINT_KEY = 'dsh.layout.rightHintShown';
export const DSH_CONTAINER_ID = 'workbench.view.extension.dsh';

/** Команды, которые могут переместить view/контейнер (разные версии VS Code). */
export const MOVE_RIGHT_COMMANDS: readonly {
  readonly command: string;
  readonly args: readonly string[];
}[] = [
  { command: 'workbench.action.moveViewToSecondarySideBar', args: ['dsh.sessions'] },
  { command: 'workbench.action.moveView', args: ['dsh.sessions'] },
  { command: 'workbench.action.moveFocusedView', args: ['secondarySidebar'] }
];

export type MoveResult = 'moved' | 'manual';

export interface LayoutPorts {
  readonly executeCommand: (command: string, ...args: unknown[]) => Promise<unknown> | unknown;
  readonly showInformationMessage: (
    message: string,
    ...actions: string[]
  ) => PromiseLike<string | undefined> | string | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /**
   * Проверка, что DSH действительно оказался справа. VS Code не даёт API
   * «где контейнер», поэтому без verify команда не объявляет moved
   * (false-positive запрещён).
   */
  readonly verifyMoved?: (() => Promise<boolean> | boolean) | undefined;
}

const MANUAL_INSTRUCTION =
  'Перетащите иконку DSH из левой панели в правую (Secondary Sidebar) — дерево файлов останется слева. VS Code запомнит положение.';

/** Команда «DSH: Открыть справа». */
export async function moveDshToRight(ports: LayoutPorts): Promise<MoveResult> {
  for (const candidate of MOVE_RIGHT_COMMANDS) {
    try {
      await ports.executeCommand(candidate.command, ...candidate.args);
      if (ports.verifyMoved !== undefined && (await ports.verifyMoved())) {
        ports.log?.(`layout: ${candidate.command} выполнен, DSH справа`);
        return 'moved';
      }
      ports.log?.(
        `layout: ${candidate.command} резолвился, но положение DSH не подтверждено`
      );
    } catch (error) {
      ports.log?.(
        `layout: ${candidate.command} недоступен (${error instanceof Error ? error.message : String(error)})`
      );
    }
  }
  ports.log?.('layout: команды перемещения недоступны — показываю инструкцию');
  await ports.showInformationMessage(`DSH не удалось переместить командой. ${MANUAL_INSTRUCTION}`, 'Понятно');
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
  // Подсказка одноразовая независимо от ответа (dismiss тоже считается).
  await storage.set(LAYOUT_HINT_KEY, true);
  if (answer === 'Как?') {
    await moveDshToRight(ports);
  }
  return 'shown';
}
