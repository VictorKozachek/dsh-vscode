import assert from 'node:assert/strict';
import test from 'node:test';

import {
  actionsFor,
  filterAndSortSessions,
  formatRelativeTime,
  groupSessions
} from '../webview/src/sessions/sessionsModel.ts';

const NOW = new Date('2026-11-17T12:00:00Z');
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();

test('formatRelativeTime: границы сейчас/минуты/часы/дни/месяцы/годы', () => {
  assert.equal(formatRelativeTime(ago(10_000), NOW).text, 'сейчас');
  assert.equal(formatRelativeTime(ago(59 * 60_000), NOW).text, '59 мин');
  assert.equal(formatRelativeTime(ago(60 * 60_000), NOW).text, '1 ч');
  assert.equal(formatRelativeTime(ago(23 * 3_600_000), NOW).text, '23 ч');
  assert.equal(formatRelativeTime(ago(24 * 3_600_000), NOW).text, '1 д');
  assert.equal(formatRelativeTime(ago(2 * 86_400_000), NOW).text, '2 д');
  assert.equal(formatRelativeTime(ago(60 * 86_400_000), NOW).text, '2 мес');
  assert.equal(formatRelativeTime(ago(400 * 86_400_000), NOW).text, '1 г');
  assert.equal(formatRelativeTime('bad', NOW).text, '—');
  // будущее не уходит в отрицательные значения
  assert.equal(formatRelativeTime(new Date(NOW.getTime() + 60_000).toISOString(), NOW).text, 'сейчас');
});

const sessions = [
  { id: 'a', title: 'Первая', updatedAt: ago(3_600_000), active: false },
  { id: 'b', title: 'Активная', updatedAt: ago(10 * 86_400_000), active: true },
  { id: 'c', title: 'Старая', updatedAt: ago(40 * 86_400_000), active: false }
];

test('filterAndSortSessions: поиск по названию, активная первой, свежие выше', () => {
  assert.deepEqual(filterAndSortSessions(sessions, '').map((s) => s.id), ['b', 'a', 'c']);
  assert.deepEqual(filterAndSortSessions(sessions, 'пер').map((s) => s.id), ['a']);
  assert.deepEqual(filterAndSortSessions(sessions, 'нет такой'), []);
});

test('groupSessions: счётчик, activeId, hover-действия', () => {
  const group = groupSessions({ workspaceName: 'FirstOne', sessions, activeId: null });
  assert.equal(group.workspaceName, 'FirstOne');
  assert.equal(group.activeId, 'b');
  assert.equal(group.sessions.length, 3);
  assert.deepEqual(actionsFor({ id: 'x', title: 'x', updatedAt: '', active: false }), ['rename']);
  assert.deepEqual(
    actionsFor({ id: 'x', title: 'x', updatedAt: '', active: true, actions: ['stop', 'delete'] }),
    ['stop', 'delete']
  );
});
