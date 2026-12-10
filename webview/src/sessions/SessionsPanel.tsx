import type { ReactElement } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  actionsFor,
  formatRelativeTime,
  groupSessions,
  isActivationKey,
  isOwnRowEventTarget,
  nextRowIndex,
  RELATIVE_TIME_REFRESH_MS,
  SESSION_ACTION_LABELS,
  type SessionAction,
  type SessionRowDto,
  type SessionsGroupDto
} from './sessionsModel';

/** Список сессий как в приложении DSH: группа, поиск, относительное время. */
export function SessionsPanel({
  group,
  onSelect,
  onAction,
  onRefresh,
  onClose
}: {
  readonly group: SessionsGroupDto;
  readonly onSelect: (id: string) => void;
  readonly onAction: (id: string, action: SessionAction) => void;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const [now, setNow] = useState(() => new Date());
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), RELATIVE_TIME_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const sessions = useMemo(() => groupSessions(group, query).sessions, [group, query]);

  const moveFocus = (delta: number): void => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-session-row]');
    if (rows === undefined || rows.length === 0) {
      return;
    }
    const active = document.activeElement;
    const index = [...rows].findIndex((row) => row === active);
    const next = nextRowIndex(index, rows.length, delta);
    if (next >= 0) {
      rows[next]?.focus();
    }
  };

  return (
    <section className="dsh-sessions" aria-label="Сессии DSH">
      <header className="dsh-sessions__header">
        <span className="dsh-sessions__folder" aria-hidden="true">
          📁
        </span>
        <strong>{group.workspaceName}</strong>
        <span className="dsh-sessions__count">{sessions.length}</span>
        <button type="button" className="dsh-button" onClick={onRefresh} aria-label="Обновить">
          ⟳
        </button>
        <button type="button" className="dsh-button" onClick={onClose} aria-label="Закрыть">
          ×
        </button>
      </header>
      <input
        className="dsh-sessions__search"
        type="search"
        placeholder="Поиск по названию"
        aria-label="Поиск сессий"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {group.error === undefined ? null : (
        <p className="dsh-sessions__error" role="alert">
          {group.error}
        </p>
      )}
      <div
        className="dsh-sessions__list"
        role="listbox"
        aria-label="Список сессий"
        ref={listRef}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            moveFocus(1);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            moveFocus(-1);
          }
        }}
      >
        {sessions.length === 0 ? (
          <p className="dsh-sessions__empty">
            {query === '' ? 'Сессий нет — создайте первую' : 'Ничего не найдено'}
          </p>
        ) : (
          sessions.map((session) => (
            <div
              key={session.id}
              className={`dsh-sessions__row${session.active ? ' dsh-sessions__row--active' : ''}`}
              role="option"
              aria-selected={session.active}
              tabIndex={0}
              data-session-row
              onClick={() => onSelect(session.id)}
              onKeyDown={(event) => {
                // Enter/Space на вложенной кнопке действия не должны
                // переключать сессию — кнопка сама обработает активацию.
                if (!isOwnRowEventTarget(event.target, event.currentTarget)) {
                  return;
                }
                if (isActivationKey(event.key)) {
                  event.preventDefault();
                  onSelect(session.id);
                }
              }}
            >
              <span className="dsh-sessions__title">{session.title || 'Без названия'}</span>
              {session.active ? (
                <span className="dsh-sessions__badge" aria-label="активная">
                  активна
                </span>
              ) : null}
              <time
                className="dsh-sessions__time"
                dateTime={session.updatedAt}
                title={formatRelativeTime(session.updatedAt, now).title}
              >
                {formatRelativeTime(session.updatedAt, now).text}
              </time>
              <span className="dsh-sessions__actions">
                {actionsFor(session).map((action) => (
                  <button
                    key={action}
                    type="button"
                    className="dsh-button"
                    aria-label={SESSION_ACTION_LABELS[action]}
                    title={SESSION_ACTION_LABELS[action]}
                    onClick={(event) => {
                      event.stopPropagation();
                      onAction(session.id, action);
                    }}
                  >
                    {action === 'rename' ? '✎' : action === 'stop' ? '■' : '🗑'}
                  </button>
                ))}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export type { SessionRowDto, SessionsGroupDto };
