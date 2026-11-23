/**
 * Fallback-диспетчер без плагина (#037): следит за карточками и рассылает
 * наряды сессиям через ACP `session/prompt`. Ключи состояния совместимы с
 * `.kanban/.watcher-state.json` плагина (`id:status:updated`).
 */

import type { KanbanCard, KanbanStatus } from '../views/kanban';

export interface DispatcherRoles {
  readonly reviewer?: string | undefined;
  readonly verifier?: string | undefined;
  readonly dispatcher?: string | undefined;
}

export interface KanbanNotice {
  readonly key: string;
  readonly cardId: string;
  readonly status: KanbanStatus;
  readonly sessionId: string;
  readonly kind: 'returned' | 'review' | 'test' | 'merge' | 'assign';
  readonly text: string;
}

const RETURNED_FROM = new Set<string>(['in-review', 'testing', 'ready', 'blocked']);

export function deliveryKey(card: KanbanCard, status: string): string {
  // Плагин для асайна добавляет owner: `id:todo:updated:owner`
  // (`dsh-kanban/lib/backlog-notices.js`), иначе после появления плагина
  // наряд выдался бы повторно.
  if (status === 'todo') {
    return `${card.id}:todo:${card.updated}:${card.owner}`;
  }
  return `${card.id}:${status}:${card.updated}`;
}

function commandTail(card: KanbanCard): string {
  return `bin/task-move.sh ${card.id}`;
}

function notice(
  card: KanbanCard,
  status: KanbanStatus,
  sessionId: string,
  kind: KanbanNotice['kind'],
  text: string
): KanbanNotice {
  return {
    key: deliveryKey(card, status),
    cardId: card.id,
    status,
    sessionId,
    kind,
    text
  };
}

/** Наряды по переходам/асайнам — правила как у плагина `dsh-kanban`. */
export function planNotices(
  previous: ReadonlyMap<string, KanbanCard>,
  next: ReadonlyMap<string, KanbanCard>,
  roles: DispatcherRoles
): KanbanNotice[] {
  const notices: KanbanNotice[] = [];
  for (const [id, card] of next) {
    const before = previous.get(id);
    const status = card.status;
    const title = card.title === '' ? '' : ` «${card.title}»`;
    const place = `.kanban/tasks/${id}.md`;
    const assignment = before === undefined || before.owner !== card.owner;
    if (status === 'todo' && assignment && card.owner !== '') {
      notices.push(
        notice(
          card,
          status,
          card.owner,
          'assign',
          `Тебе назначена #${id}${title}. Возьми в работу: bin/task-move.sh ${id} in-progress --owner "$DSH_SESSION_ID" --role worker; карточка: ${place}`
        )
      );
      continue;
    }
    if (before !== undefined && before.status === status) {
      continue;
    }
    if (status === 'in-progress') {
      if (before === undefined || !RETURNED_FROM.has(before.status) || card.owner === '') {
        continue;
      }
      notices.push(
        notice(
          card,
          status,
          card.owner,
          'returned',
          `Доска: карточка #${id}${title} вернулась в работу из «${before.status}». Прочитай ${place} и продолжай. Закончишь — ${commandTail(card)} in-review --role worker --tokens auto --note "..."`
        )
      );
      continue;
    }
    if (status === 'in-review') {
      const target = roles.reviewer;
      if (target !== undefined && target !== '' && target !== card.owner) {
        notices.push(
          notice(
            card,
            status,
            target,
            'review',
            `Доска: карточка #${id}${title} ждёт ревью (${place}). Принял — ${commandTail(card)} testing --role reviewer; замечания — ${commandTail(card)} in-progress --role reviewer --note "..."`
          )
        );
      }
      continue;
    }
    if (status === 'testing') {
      const target = roles.verifier;
      if (target !== undefined && target !== '' && target !== card.owner) {
        notices.push(
          notice(
            card,
            status,
            target,
            'test',
            `Доска: карточка #${id}${title} ждёт тестирования (${place}). Прошло — ${commandTail(card)} ready --role verifier; не прошло — ${commandTail(card)} in-progress --role verifier --note "..."`
          )
        );
      }
      continue;
    }
    if (status === 'ready') {
      const target = roles.dispatcher;
      if (target !== undefined && target !== '') {
        notices.push(
          notice(
            card,
            status,
            target,
            'merge',
            `Доска: карточка #${id}${title} готова к слиянию: bin/task-commit.sh ${card.id}`
          )
        );
      }
    }
  }
  return notices;
}

export type StateMap = Readonly<Record<string, unknown>>;

export interface DispatchPorts {
  readonly readState: () => Promise<StateMap>;
  readonly writeState: (state: Record<string, unknown>) => Promise<void>;
  readonly deliver: (notices: readonly KanbanNotice[]) => Promise<readonly string[]>;
  readonly log?: ((line: string) => void) | undefined;
}

export interface DispatchResult {
  readonly planned: readonly KanbanNotice[];
  readonly delivered: readonly string[];
  readonly failed: readonly string[];
}

/** Один проход: планирует по снимку, доставляет новые, сохраняет ключи. */
export async function dispatchNotices(
  previous: ReadonlyMap<string, KanbanCard>,
  next: ReadonlyMap<string, KanbanCard>,
  roles: DispatcherRoles,
  ports: DispatchPorts
): Promise<DispatchResult> {
  const state = { ...(await ports.readState()) };
  const planned = planNotices(previous, next, roles);
  const fresh = planned.filter((item) => state[item.key] === undefined);
  if (fresh.length === 0) {
    return { planned, delivered: [], failed: [] };
  }
  const delivered = await ports.deliver(fresh);
  for (const key of delivered) {
    state[key] = new Date().toISOString();
  }
  if (delivered.length > 0) {
    await ports.writeState(state);
  }
  const failed = fresh
    .map((item) => item.key)
    .filter((key) => !delivered.includes(key));
  ports.log?.(
    `dispatcher: нарядов ${String(planned.length)}, доставлено ${String(delivered.length)}, ошибок ${String(failed.length)}`
  );
  return { planned, delivered, failed };
}
