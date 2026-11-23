/** Действия с карточками через скрипты набора (#037), без плагина. */

export type CardAction = 'promote' | 'backlog' | 'merge' | 'newTask';

export interface CardActionRequest {
  readonly action: CardAction;
  readonly cardId?: string | undefined;
  readonly status?: string | undefined;
  readonly title?: string | undefined;
  readonly owner?: string | undefined;
}

export interface ActionPorts {
  readonly repoRoot: string;
  readonly execScript: (
    script: string,
    args: readonly string[]
  ) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
  readonly confirm: (message: string) => Promise<boolean>;
  readonly showError: (message: string) => void;
  readonly log?: ((line: string) => void) | undefined;
}

export interface ActionResult {
  readonly ok: boolean;
  readonly message: string;
}

/** Какие действия доступны карточке в статусе. */
export function actionsForStatus(status: string): readonly CardAction[] {
  switch (status) {
    case 'backlog':
      return ['promote'];
    case 'todo':
      return ['promote', 'backlog'];
    case 'ready':
      return ['merge'];
    default:
      return [];
  }
}

function commandFor(request: CardActionRequest): { script: string; args: string[]; confirm?: string } | null {
  if (request.action === 'newTask') {
    const title = request.title?.trim() ?? '';
    if (title === '') {
      return null;
    }
    return { script: 'bin/task-new.sh', args: [title, '--backlog'] };
  }
  const id = request.cardId?.trim() ?? '';
  if (id === '') {
    return null;
  }
  if (request.action === 'promote') {
    const owner = request.owner?.trim();
    if (owner === undefined || owner === '') {
      return null;
    }
    return {
      script: 'bin/task-move.sh',
      args: [id, 'todo', '--owner', owner],
      confirm: `Выдать карточку #${id} исполнителю ${owner}?`
    };
  }
  if (request.action === 'backlog') {
    return { script: 'bin/task-move.sh', args: [id, 'backlog'] };
  }
  return {
    script: 'bin/task-commit.sh',
    args: [id],
    confirm: `Влить ветку карточки #${id}? Действие изменит main.`
  };
}

/** Выполняет действие скриптом набора; ошибки возвращает текстом (в UI). */
export async function runCardAction(
  ports: ActionPorts,
  request: CardActionRequest
): Promise<ActionResult> {
  const command = commandFor(request);
  if (command === null) {
    const message =
      request.action === 'promote'
        ? 'Не выбран исполнитель для выдачи карточки.'
        : 'Недостаточно данных для действия.';
    ports.showError(message);
    return { ok: false, message };
  }
  if (command.confirm !== undefined) {
    if (!(await ports.confirm(command.confirm))) {
      return { ok: false, message: 'Действие отменено.' };
    }
  }
  try {
    ports.log?.(`kanban: ${command.script} ${command.args.join(' ')}`);
    const result = await ports.execScript(command.script, command.args);
    if (result.code !== 0) {
      const message = `${command.script} завершился с кодом ${String(result.code)}: ${
        result.stderr.trim() || result.stdout.trim() || 'без вывода'
      }`;
      ports.showError(message);
      return { ok: false, message };
    }
    const message = result.stdout.trim() || `${command.script}: готово`;
    return { ok: true, message };
  } catch (error) {
    const message = `${command.script}: ${error instanceof Error ? error.message : String(error)}`;
    ports.showError(message);
    return { ok: false, message };
  }
}
