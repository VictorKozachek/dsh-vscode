/** Модель списка сессий как в приложении DSH (#026). Без React/vscode. */

export interface SessionRowDto {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly active: boolean;
  readonly actions?: readonly SessionAction[];
}

export type SessionAction = 'rename' | 'stop' | 'delete';

export interface SessionsGroupDto {
  readonly workspaceName: string;
  readonly sessions: readonly SessionRowDto[];
  readonly activeId: string | null;
  readonly error?: string | undefined;
}

export interface RelativeTime {
  readonly text: string;
  readonly title: string;
}

/** Относительное время обновляется раз в минуту без полной перерисовки. */
export const RELATIVE_TIME_REFRESH_MS = 60_000;

/** Следующий индекс строки для стрелок ↑/↓ (с зажимом в границах). */
export function nextRowIndex(index: number, length: number, delta: number): number {
  if (length <= 0) {
    return -1;
  }
  if (index < 0) {
    // Фокуса ещё нет: ↓ ведёт на первую строку, ↑ — на последнюю.
    return delta > 0 ? 0 : length - 1;
  }
  return Math.min(length - 1, Math.max(0, index + delta));
}

/** Enter/Space активируют строку сессии. */
export function isActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' ';
}

/**
 * Событие пришло от самой строки, а не всплыло из вложенной кнопки действия
 * (#026). Иначе Enter/Space на «✎»/«■» переключал бы сессию вместо действия.
 */
export function isOwnRowEventTarget(target: unknown, currentTarget: unknown): boolean {
  return target === currentTarget;
}

/** Доступные имена hover-действий для скринридеров. */
export const SESSION_ACTION_LABELS: Readonly<Record<SessionAction, string>> = {
  rename: 'Переименовать',
  stop: 'Остановить',
  delete: 'Удалить'
};

/** «сейчас», «5 мин», «4 ч», «2 д», «3 мес», иначе дата. */
export function formatRelativeTime(updatedAt: string, now: Date = new Date()): RelativeTime {
  const timestamp = Date.parse(updatedAt);
  if (Number.isNaN(timestamp)) {
    return { text: '—', title: updatedAt };
  }
  const deltaMs = Math.max(0, now.getTime() - timestamp);
  const minutes = Math.floor(deltaMs / 60_000);
  const hours = Math.floor(deltaMs / 3_600_000);
  const days = Math.floor(deltaMs / 86_400_000);
  const months = Math.floor(days / 30);
  let text: string;
  if (minutes < 1) {
    text = 'сейчас';
  } else if (minutes < 60) {
    text = `${String(minutes)} мин`;
  } else if (hours < 24) {
    text = `${String(hours)} ч`;
  } else if (days < 30) {
    text = `${String(days)} д`;
  } else if (months < 12) {
    text = `${String(months)} мес`;
  } else {
    text = `${String(Math.floor(months / 12))} г`;
  }
  return { text, title: new Date(timestamp).toLocaleString() };
}

/** Поиск по названию/ id, сортировка: активная, затем свежие. */
export function filterAndSortSessions(
  sessions: readonly SessionRowDto[],
  query: string
): SessionRowDto[] {
  const needle = query.trim().toLowerCase();
  return sessions
    .filter(
      (session) =>
        needle === '' ||
        session.title.toLowerCase().includes(needle) ||
        session.id.toLowerCase().includes(needle)
    )
    .slice()
    .sort((left, right) => {
      if (left.active !== right.active) {
        return left.active ? -1 : 1;
      }
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
}

/** Группирует по воркспейсу (пока один), добавляет счётчик. */
export function groupSessions(group: SessionsGroupDto, query = ''): SessionsGroupDto {
  const sessions = filterAndSortSessions(group.sessions, query);
  return {
    ...group,
    sessions,
    activeId: sessions.find((session) => session.active)?.id ?? null
  };
}

/** Доступные hover-действия (зависят от состояния сессии). */
export function actionsFor(session: SessionRowDto): readonly SessionAction[] {
  return session.actions ?? ['rename'];
}
