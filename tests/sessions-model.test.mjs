import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSessionsView,
  bucketOf,
  GROUP_LABELS,
  sessionLabel,
  SessionRefreshLoop,
  SETTINGS_HINT
} from '../extension/src/views/sessionsModel.ts';

const NOW = new Date('2026-11-13T18:00:00.000Z');

function snapshot(overrides = {}) {
  return {
    workspaceId: 'ws-1',
    sessionId: null,
    title: null,
    status: 'active',
    turnId: null,
    updatedAt: `2026-11-13T12:00:00.000Z`,
    ...overrides
  };
}

function session(id, updatedAt, overrides = {}) {
  return { id, workspaceId: 'ws-1', updatedAt, ...overrides };
}

test('группировка по дате и сортировка внутри группы', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'sess-today-old' }),
    sessions: [
      session('sess-old', '2026-10-01T10:00:00.000Z'),
      session('sess-yesterday', '2026-11-12T20:00:00.000Z'),
      session('sess-today-old', '2026-11-13T09:00:00.000Z'),
      session('sess-today-new', '2026-11-13T17:00:00.000Z')
    ]
  });

  assert.equal(view.kind, 'ready');
  assert.deepEqual(
    view.groups.map((group) => [group.key, group.items.map((item) => item.id)]),
    [
      ['today', ['sess-today-old', 'sess-today-new']],
      ['yesterday', ['sess-yesterday']],
      ['earlier', ['sess-old']]
    ]
  );
  assert.equal(view.groups[0].label, GROUP_LABELS.today);
  assert.equal(view.activeSessionId, 'sess-today-old');
  assert.equal(view.groups[0].items[0].badge, 'active', 'активная сессия первая');
  assert.equal(view.groups[0].items[0].contextValue, 'dshSession.active');
  assert.equal(view.groups[0].items[1].badge, 'idle');
});

test('занятая сессия: contextValue для действия «Открыть в приложении»', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: null }),
    sessions: [session('sess-locked', '2026-11-13T10:00:00.000Z', { locked: true })]
  });
  const item = view.groups[0].items[0];
  assert.equal(item.badge, 'locked');
  assert.equal(item.contextValue, 'dshSession.locked');
  assert.match(item.tooltip, /занята приложением/);
});

test('бакеты дат: сегодня/вчера/ранее и битая дата', () => {
  // Даты локальные: группировка идёт по локальному дню пользователя.
  const local = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).toISOString();
  const now = new Date(2026, 10, 13, 18, 0);
  assert.equal(bucketOf(local(2026, 11, 13, 10, 0), now), 'today');
  assert.equal(bucketOf(local(2026, 11, 12, 23, 59), now), 'yesterday');
  assert.equal(bucketOf(local(2026, 11, 1, 10, 0), now), 'earlier');
  assert.equal(bucketOf('не дата', now), 'earlier');
});

test('заголовок: title или короткий id, tooltip с деталями', () => {
  assert.equal(sessionLabel(session('abcdef1234567890')), 'Сессия abcdef12');
  assert.equal(sessionLabel(session('x', '2026-11-13T10:00:00.000Z', { title: '  Мой чат ' })), 'Мой чат');

  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 's' }),
    sessions: [session('s', '2026-11-13T10:00:00.000Z', { title: 'Сессия дня' })]
  });
  assert.equal(view.kind, 'ready');
  const item = view.groups[0].items[0];
  assert.equal(item.label, 'Сессия дня');
  assert.match(item.tooltip, /id: s/);
  assert.match(item.tooltip, /клик: уже активна/);
});

test('состояния: загрузка, пусто, ошибка', () => {
  assert.equal(
    buildSessionsView({ now: NOW, snapshot: snapshot({ status: 'restoring' }), sessions: [], loading: true }).kind,
    'loading'
  );
  assert.equal(buildSessionsView({ now: NOW, snapshot: snapshot(), sessions: [] }).kind, 'empty');

  const error = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ status: 'offline' }),
    sessions: [],
    error: 'spawn ENOENT'
  });
  assert.equal(error.kind, 'error');
  assert.deepEqual(error.error, {
    message: 'spawn ENOENT',
    canRetry: true,
    settingsHint: SETTINGS_HINT
  });

  const offline = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ status: 'offline' }),
    sessions: [session('s', '2026-11-13T10:00:00.000Z')]
  });
  assert.equal(offline.kind, 'ready', 'сохранённые сессии видны при offline');
  assert.equal(offline.offline, true);
});

test('SessionRefreshLoop: опрос только пока видимо, reset переставляет таймер', () => {
  const tasks = [];
  let refreshes = 0;
  const loop = new SessionRefreshLoop({
    refresh: () => {
      refreshes += 1;
    },
    intervalMs: 5000,
    schedule: (callback, delayMs) => {
      const task = { callback, delayMs, cancelled: false };
      tasks.push(task);
      return task;
    },
    cancel: (task) => {
      task.cancelled = true;
    }
  });

  const pending = () => tasks.filter((task) => !task.cancelled);

  loop.start();
  assert.equal(pending().length, 1);
  assert.equal(pending()[0].delayMs, 5000);

  loop.reset();
  assert.equal(pending().length, 1, 'старый таймер отменён, новый поставлен');

  const task = pending()[0];
  task.cancelled = true;
  task.callback();
  assert.equal(refreshes, 1);
  assert.equal(pending().length, 1, 'после срабатывания опрос продолжается');

  loop.stop();
  assert.equal(pending().length, 0);
  assert.equal(loop.running, false);
});

test('активная сессия первой глобально: её группа поднимается наверх', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'sess-old' }),
    sessions: [
      session('sess-old', '2026-10-01T10:00:00.000Z'),
      session('sess-today', '2026-11-13T10:00:00.000Z')
    ]
  });
  assert.equal(view.kind, 'ready');
  assert.equal(view.groups[0].key, 'earlier');
  assert.equal(view.groups[0].items[0].id, 'sess-old');
  assert.equal(view.groups[0].items[0].badge, 'active');
});

test('активная сессия дополняется из снимка, если её нет в list', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({
      sessionId: 'sess-active',
      title: 'Активная',
      updatedAt: '2026-11-13T12:00:00.000Z'
    }),
    sessions: [session('sess-other', '2026-11-13T10:00:00.000Z')]
  });
  assert.equal(view.kind, 'ready');
  const ids = view.groups.flatMap((group) => group.items.map((item) => item.id));
  assert.ok(ids.includes('sess-active'));
  assert.equal(ids[0], 'sess-active');
  const active = view.groups[0].items[0];
  assert.equal(active.badge, 'active');
  assert.equal(active.label, 'Активная');
});

test('подпись с пресетом и моделью, бейдж error для статуса error', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: null }),
    filter: 'all',
    sessions: [
      session('sess-1', '2026-11-13T10:00:00.000Z', {
        preset: 'worker',
        model: 'deepseek-v4',
        status: 'error'
      })
    ]
  });
  assert.equal(view.kind, 'ready');
  const item = view.groups[0].items[0];
  assert.match(item.description, /worker/);
  assert.match(item.description, /deepseek-v4/);
  assert.equal(item.badge, 'error');
  assert.match(item.tooltip, /пресет: worker/);
});

test('пустой session.list + активная из снимка → ready с активной (ACP-кейс)', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'active', title: 'Активная', status: 'active' }),
    sessions: []
  });
  assert.equal(view.kind, 'ready');
  assert.equal(view.groups[0].items[0].id, 'active');
  assert.equal(view.groups[0].items[0].badge, 'active');

  const loading = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'active' }),
    sessions: [],
    loading: true
  });
  assert.equal(loading.kind, 'ready', 'loading не перекрывает активную');
});

test('bucketOf: «вчера» — календарный вчерашний день', () => {
  const now = new Date(2026, 10, 13, 10, 0, 0);
  assert.equal(bucketOf(new Date(2026, 10, 12, 23, 59, 0).toISOString(), now), 'yesterday');
  assert.equal(bucketOf(new Date(2026, 10, 11, 23, 59, 0).toISOString(), now), 'earlier');
});

test('locked-сессия: бейдж и подсказка «занята приложением»', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'other' }),
    sessions: [session('s', '2026-11-13T10:00:00.000Z', { title: 'Чужая', locked: true })]
  });
  const item = view.groups.flatMap((group) => group.items).find((entry) => entry.id === 's');
  assert.ok(item);
  assert.equal(item.badge, 'locked');
  assert.match(item.description, /занята приложением/);
  assert.match(item.tooltip, /read-only/);
});

test('sessionLabel: id с префиксом session- не попадает в имя', () => {
  assert.equal(
    sessionLabel({ id: 'session-6b8d090d-8852-4f60', workspaceId: 'ws', updatedAt: '' }),
    'Сессия 6b8d090d'
  );
  assert.equal(
    sessionLabel({ id: 'session-6b8d', workspaceId: 'ws', title: '  ', updatedAt: '' }),
    'Сессия 6b8d'
  );
  assert.equal(
    sessionLabel({ id: 'session-6b8d', workspaceId: 'ws', title: 'Оркестратор', updatedAt: '' }),
    'Оркестратор'
  );
});

test('offline: сохранённые сессии показываются с offline-флагом', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: { ...snapshot(), status: 'offline' },
    sessions: [session('s', '2026-11-13T10:00:00.000Z', { title: 'Store' })]
  });
  assert.equal(view.kind, 'ready');
  assert.equal(view.offline, true);
  assert.equal(view.groups[0].items[0].label, 'Store');
});


test('#040: по умолчанию «мои» — роли скрыты, переключатель показывает их', () => {
  const sessions = [
    session('mine-1', '2026-11-13T10:00:00.000Z', { title: 'Моя сессия', preset: 'standard' }),
    session('role-1', '2026-11-13T11:00:00.000Z', { title: 'Worker', preset: 'worker' }),
    session('role-2', '2026-11-13T12:00:00.000Z', { title: 'Reviewer', preset: 'reviewer' })
  ];
  const mine = buildSessionsView({ now: NOW, snapshot: snapshot(), sessions });
  assert.equal(mine.kind, 'ready');
  assert.equal(mine.filter, 'mine');
  assert.equal(mine.mineCount, 1);
  assert.equal(mine.roleCount, 2);
  assert.deepEqual(
    mine.groups.flatMap((group) => group.items.map((item) => item.id)),
    ['mine-1'],
    'по умолчанию только своя сессия'
  );

  const all = buildSessionsView({ now: NOW, snapshot: snapshot(), sessions, filter: 'all' });
  assert.equal(all.kind, 'ready');
  const items = all.groups.flatMap((group) => group.items);
  assert.equal(items.length, 3);
  const worker = items.find((item) => item.id === 'role-1');
  assert.equal(worker?.role, 'worker');
  assert.match(worker?.description ?? '', /роль: worker/);
  assert.equal(items.find((item) => item.id === 'mine-1')?.role, undefined);

  const roles = buildSessionsView({
    now: NOW,
    snapshot: snapshot(),
    sessions,
    filter: 'roles-only'
  });
  assert.equal(roles.kind, 'ready');
  assert.deepEqual(
    roles.groups.flatMap((group) => group.items.map((item) => item.id)).sort(),
    ['role-1', 'role-2']
  );
});

test('#040: если «моих» нет — подсказка «Показать сессии ролей» с командой', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot(),
    sessions: [session('role-1', '2026-11-13T11:00:00.000Z', { preset: 'worker' })],
    filter: 'mine'
  });
  assert.equal(view.kind, 'ready');
  assert.deepEqual(view.groups, []);
  assert.equal(view.notice?.label, 'Показать сессии ролей (1)');
  assert.deepEqual(view.notice?.command, {
    command: 'dsh.sessions.toggleRoles',
    title: 'Показать сессии ролей'
  });
});

test('#040: поиск по названию без учёта регистра; пусто — подсказка', () => {
  const sessions = [
    session('s-1', '2026-11-13T10:00:00.000Z', { title: 'Ремонт кухни' }),
    session('s-2', '2026-11-13T11:00:00.000Z', { title: 'Другое' })
  ];
  const found = buildSessionsView({
    now: NOW,
    snapshot: snapshot(),
    sessions,
    query: '  КУХНИ '
  });
  assert.equal(found.kind, 'ready');
  assert.deepEqual(
    found.groups.flatMap((group) => group.items.map((item) => item.id)),
    ['s-1']
  );
  assert.equal(found.query, 'КУХНИ');

  const empty = buildSessionsView({
    now: NOW,
    snapshot: snapshot(),
    sessions,
    query: 'ничего-нет'
  });
  assert.equal(empty.kind, 'ready');
  assert.deepEqual(empty.groups, []);
  assert.match(empty.notice?.label ?? '', /Ничего не найдено по «ничего-нет»/);
  assert.equal(empty.notice?.command?.command, 'dsh.sessions.search');
});

test('#040: активная ролевая сессия не прячется фильтром «мои»', () => {
  const view = buildSessionsView({
    now: NOW,
    snapshot: snapshot({ sessionId: 'role-active' }),
    sessions: [session('role-active', '2026-11-13T11:00:00.000Z', { preset: 'dispatcher' })],
    filter: 'mine'
  });
  assert.equal(view.kind, 'ready');
  assert.deepEqual(
    view.groups.flatMap((group) => group.items.map((item) => item.id)),
    ['role-active']
  );
});
