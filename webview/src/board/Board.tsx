import type { ReactElement } from 'react';
import {
  cardBadges,
  type BoardCardDto,
  type BoardDataDto
} from './boardModel';

/** Доска Kanban: колонки, карточки, статус плагина (#036). */
export function Board({
  data,
  onRefresh,
  onInstall,
  onOpenCard,
  onCreateBoard,
  onAction,
  onNewTask,
  onOpenBranch,
  onOpenDiff,
  pluginBannerHidden = false,
  onHidePlugin
}: {
  readonly data: BoardDataDto;
  readonly onRefresh: () => void;
  readonly onInstall: () => void;
  readonly onOpenCard: (card: BoardCardDto) => void;
  readonly onCreateBoard: () => void;
  readonly onAction?: ((card: BoardCardDto, action: 'promote' | 'backlog' | 'merge') => void) | undefined;
  readonly onNewTask?: (() => void) | undefined;
  readonly onOpenBranch?: ((card: BoardCardDto) => void) | undefined;
  readonly onOpenDiff?: ((card: BoardCardDto) => void) | undefined;
  readonly pluginBannerHidden?: boolean | undefined;
  readonly onHidePlugin?: (() => void) | undefined;
}): ReactElement {

  return (
    <section className="dsh-board" aria-label="Kanban доска">
      <header className="dsh-board__header">
        <strong>Kanban</strong>
        <span className="dsh-board__count">
          {data.columns.reduce((total, column) => total + column.cards.length, 0)} карточек
        </span>
        <button type="button" className="dsh-button" onClick={onRefresh} aria-label="Обновить доску">
          ⟳
        </button>
        <button type="button" className="dsh-button" onClick={onNewTask}>
          Новая задача
        </button>
      </header>
      {!pluginBannerHidden ? (
        <div className={`dsh-board__plugin${data.plugin.installed ? ' dsh-board__plugin--ok' : ''}`} role="status">
          {data.plugin.installed
            ? `Kanban: плагин DSH активен — наряды рассылаются (профиль ${data.plugin.profile})`
            : `Kanban: плагин не установлен (профиль ${data.plugin.profile}${
                data.plugin.source === undefined ? '' : `, источник: ${data.plugin.source}`
              })`}
          {data.plugin.installed ? null : (
            <span className="dsh-board__plugin-actions">
              <button type="button" className="dsh-button" onClick={onInstall}>
                Установить
              </button>
              <button
                type="button"
                className="dsh-button"
                onClick={() => onHidePlugin?.()}
              >
                Работать со встроенной доской
              </button>
            </span>
          )}
        </div>
      ) : null}
      {data.empty ? (
        <div className="dsh-board__empty">
          <p>В проекте нет `.kanban/tasks` — создать доску?</p>
          <button type="button" className="dsh-button" onClick={onCreateBoard}>
            Создать доску
          </button>
        </div>
      ) : (
        <div className="dsh-board__columns" role="list">
          {data.columns.map((column) => (
            <div className="dsh-board__column" key={column.status} role="listitem">
              <h3 className="dsh-board__column-title">
                {column.label} <span>{column.cards.length}</span>
              </h3>
              {column.cards.map((card) => (
                <div
                  key={card.path}
                  className="dsh-board__card"
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenCard(card)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onOpenCard(card);
                    }
                  }}
                  title={card.path}
                >
                  <span className="dsh-board__card-id">{card.id}</span>
                  <span className="dsh-board__card-title">{card.title}</span>
                  <span className="dsh-board__badges">
                    {cardBadges(card).map((badge) => (
                      <span key={badge} className="dsh-board__badge">
                        {badge}
                      </span>
                    ))}
                  </span>
                  <span className="dsh-board__updated">{card.updated}</span>
                  <span className="dsh-board__actions">
                    {card.status === 'backlog' || card.status === 'todo' ? (
                      <button
                        type="button"
                        className="dsh-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onAction?.(card, 'promote');
                        }}
                      >
                        В работу
                      </button>
                    ) : null}
                    {card.status === 'todo' ? (
                      <button
                        type="button"
                        className="dsh-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onAction?.(card, 'backlog');
                        }}
                      >
                        В backlog
                      </button>
                    ) : null}
                    {card.status === 'ready' ? (
                      <button
                        type="button"
                        className="dsh-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onAction?.(card, 'merge');
                        }}
                      >
                        Влить
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="dsh-button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenBranch?.(card);
                      }}
                    >
                      Инфо о ветке
                    </button>
                    <button
                      type="button"
                      className="dsh-button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenDiff?.(card);
                      }}
                    >
                      Диф
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
