import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import test from 'node:test';

register('./helpers/ts-loader.mjs', import.meta.url);
const { workspace } = await import('./helpers/vscode-stub.mjs');
const { KanbanProvider } = await import('../extension/src/views/kanbanView.ts');

test('KanbanProvider.refresh вызывает onColumns после загрузки (диспетчер стартует)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-callback-'));
  const tasks = path.join(root, '.kanban', 'tasks');
  await mkdir(tasks, { recursive: true });
  await writeFile(
    path.join(tasks, '007.md'),
    '---\nid: "007"\ntitle: "Card"\nstatus: "testing"\nowner: "worker"\nupdated: 2026-11-19T10:00:00Z\n---\n'
  );
  workspace.workspaceFolders = [{ fsPath: root }];
  workspace.files = ['.kanban/tasks/007.md'];
  const calls = [];
  const provider = new KanbanProvider(
    () => undefined,
    (columns) => calls.push(columns)
  );
  await provider.refresh();
  assert.equal(calls.length, 1, 'колбэк вызван после refresh');
  const cards = calls[0].flatMap((column) => column.cards);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, '007');
  assert.equal(cards[0].status, 'testing');
});
