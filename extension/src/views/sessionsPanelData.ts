/**
 * DTO списка сессий для webview-панели (#026): ACP + хранилище #025.
 *
 * Модуль без `vscode`: слияние и раскладка действий проверяются в Node
 * (`tests/sessions-panel-data.test.mjs`), а `extension.ts` только поставляет
 * источники (SessionManager и SessionStore).
 */

import type { DshSessionSummary } from '@dsh-vscode/protocol';

import { mergeSessionSources, normalizeSessionId } from '../sessions/merge';
import type { SessionsGroupDto, SessionsRowDto } from './chatHtml';

/** Вход построения DTO: ACP-сессии, сохранённые сессии и активная. */
export interface BuildSessionsGroupInput {
  readonly workspaceName: string;
  readonly acpSessions?: readonly DshSessionSummary[] | undefined;
  readonly storedSessions?: readonly DshSessionSummary[] | undefined;
  readonly activeId: string | null;
  /** Ошибка ACP; сохранённые сессии всё равно показываем (#025). */
  readonly error?: string | undefined;
}

function actionsForSession(
  session: DshSessionSummary,
  activeId: string | null
): readonly ('rename' | 'stop' | 'delete')[] {
  return session.id === activeId ? ['rename', 'stop'] : ['rename'];
}

/**
 * Строит DTO панели: ACP приоритетнее по заголовку/статусу, хранилище #025
 * дополняет `title`/`model`/`preset` и даёт сессии, которых нет в ACP list.
 */
export function buildSessionsGroupDto(input: BuildSessionsGroupInput): SessionsGroupDto {
  const activeId = input.activeId === null ? null : normalizeSessionId(input.activeId);
  const merged = mergeSessionSources(
    input.acpSessions ?? [],
    input.storedSessions ?? [],
    activeId
  );
  const sessions: SessionsRowDto[] = merged.map((session) => ({
    id: session.id,
    title: session.title ?? '',
    updatedAt: session.updatedAt,
    active: session.id === activeId,
    actions: actionsForSession(session, activeId)
  }));
  if (input.error === undefined) {
    return {
      workspaceName: input.workspaceName,
      sessions,
      activeId
    };
  }
  return {
    workspaceName: input.workspaceName,
    sessions,
    activeId,
    error:
      sessions.length === 0
        ? input.error
        : `ACP недоступен — показаны сохранённые сессии (${input.error})`
  };
}
