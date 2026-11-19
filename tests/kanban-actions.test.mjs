import assert from 'node:assert/strict';
import test from 'node:test';

import { actionsForStatus, runCardAction } from '../extension/src/kanban/actions.ts';

function harness({ confirm = true, result = { code: 0, stdout: 'ok', stderr: '' }, error } = {}) {
  const calls = [];
  const errors = [];
  const confirmed = [];
  return {
    calls,
    errors,
    confirmed,
    ports: {
      repoRoot: '/repo',
      async execScript(script, args) {
        calls.push([script, ...args]);
        if (error !== undefined) {
          throw error;
        }
        return result;
      },
      async confirm(message) {
        confirmed.push(message);
        return confirm;
      },
      showError(message) {
        errors.push(message);
      }
    }
  };
}

test('actionsForStatus: backlog/todo/ready', () => {
  assert.deepEqual(actionsForStatus('backlog'), ['promote']);
  assert.deepEqual(actionsForStatus('todo'), ['promote', 'backlog']);
  assert.deepEqual(actionsForStatus('ready'), ['merge']);
  assert.deepEqual(actionsForStatus('in-progress'), []);
});

test('promote: task-move.sh todo --owner, подтверждение', async () => {
  const h = harness();
  const result = await runCardAction(h.ports, {
    action: 'promote',
    cardId: '7',
    owner: 'session-1'
  });
  assert.equal(result.ok, true);
  assert.deepEqual(h.calls, [['bin/task-move.sh', '7', 'todo', '--owner', 'session-1']]);
  assert.equal(h.confirmed.length, 1);
});

test('backlog: без подтверждения; merge требует подтверждение', async () => {
  const h = harness();
  await runCardAction(h.ports, { action: 'backlog', cardId: '7' });
  assert.deepEqual(h.calls[0], ['bin/task-move.sh', '7', 'backlog']);
  assert.equal(h.confirmed.length, 0);

  const no = harness({ confirm: false });
  const result = await runCardAction(no.ports, { action: 'merge', cardId: '8' });
  assert.equal(result.ok, false);
  assert.equal(no.calls.length, 0, 'без подтверждения скрипт не запускается');
});

test('newTask и ошибки скриптов', async () => {
  const h = harness();
  await runCardAction(h.ports, { action: 'newTask', title: 'Новая задача' });
  assert.deepEqual(h.calls[0], ['bin/task-new.sh', 'Новая задача', '--backlog']);

  const failing = harness({ result: { code: 2, stdout: '', stderr: 'грязный worktree' } });
  const failed = await runCardAction(failing.ports, { action: 'merge', cardId: '9' });
  assert.equal(failed.ok, false);
  assert.match(failing.errors[0], /кодом 2.*грязный worktree/);

  const broken = harness({ error: new Error('нет git') });
  const errored = await runCardAction(broken.ports, { action: 'backlog', cardId: '1' });
  assert.equal(errored.ok, false);
  assert.match(broken.errors[0], /нет git/);
});

test('integration: реальные bin/task-*.sh на временном git-репозитории', async () => {
  const { mkdtemp, mkdir, writeFile, readFile, copyFile, chmod } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const os = await import('node:os');
  const path = await import('node:path');
  const repo = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-actions-'));
  await mkdir(path.join(repo, 'bin'), { recursive: true });
  await mkdir(path.join(repo, '.kanban', 'tasks'), { recursive: true });
  for (const script of ['task-move.sh', 'task-usage.sh', 'task-new.sh', 'task-commit.sh']) {
    const from = path.resolve('bin', script);
    const to = path.join(repo, 'bin', script);
    await copyFile(from, to);
    await chmod(to, 0o755);
  }
  const run = (args) => promisify(execFile)('git', args, { cwd: repo });
  await run(['init', '-q']);
  await run(['config', 'user.email', 'test@example.com']);
  await run(['config', 'user.name', 'test']);
  await writeFile(
    path.join(repo, '.kanban', 'tasks', '001.md'),
    '---\nid: "001"\ntitle: "Test"\nstatus: "backlog"\nowner: ""\nrole: ""\nbranch: "task/001"\nupdated: 2026-11-19T10:00:00Z\n---\n'
  );
  await run(['add', '-A']);
  await run(['commit', '-qm', 'init']);

  const execScript = async (script, args) => {
    const { stdout, stderr } = await promisify(execFile)(path.join(repo, script), [...args], {
      cwd: repo
    });
    return { code: 0, stdout, stderr };
  };
  const ports = {
    repoRoot: repo,
    execScript,
    async confirm() {
      return true;
    },
    showError() {}
  };

  const promoted = await runCardAction(ports, { action: 'promote', cardId: '001', owner: 'session-9' });
  assert.equal(promoted.ok, true);
  assert.match(await readFile(path.join(repo, '.kanban', 'tasks', '001.md'), 'utf8'), /status: *"?todo"?/);
  assert.match(await readFile(path.join(repo, '.kanban', 'tasks', '001.md'), 'utf8'), /owner: *"?session-9"?/);

  const back = await runCardAction(ports, { action: 'backlog', cardId: '001' });
  assert.equal(back.ok, true);
  assert.match(await readFile(path.join(repo, '.kanban', 'tasks', '001.md'), 'utf8'), /status: *"?backlog"?/);

  const created = await runCardAction(ports, { action: 'newTask', title: 'Новая задача' });
  assert.equal(created.ok, true);
  const files = await import('node:fs/promises').then((fs) =>
    fs.readdir(path.join(repo, 'worktrees', '002', '.kanban', 'tasks'))
  );
  assert.ok(files.includes('002.md'), `карточка создана: ${files.join(',')}`);
});

test('integration: merge ready реальным task-commit.sh', async () => {
  const { mkdtemp, mkdir, writeFile, readFile, copyFile, chmod } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const os = await import('node:os');
  const path = await import('node:path');
  const repo = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-merge-'));
  await mkdir(path.join(repo, 'bin'), { recursive: true });
  await mkdir(path.join(repo, '.kanban', 'tasks'), { recursive: true });
  for (const script of ['task-move.sh', 'task-usage.sh', 'task-commit.sh']) {
    const to = path.join(repo, 'bin', script);
    await copyFile(path.resolve('bin', script), to);
    await chmod(to, 0o755);
  }
  const git = (args) => promisify(execFile)('git', args, { cwd: repo });
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'test']);
  const cardPath = path.join(repo, '.kanban', 'tasks', '002.md');
  await writeFile(
    cardPath,
    '---\nid: "002"\ntitle: "Merge me"\nstatus: "ready"\nowner: "session-1"\nrole: "worker"\nbranch: "task/002"\nupdated: 2026-11-19T10:00:00Z\n---\n'
  );
  await git(['add', '-A']);
  await git(['commit', '-qm', 'init']);
  await git(['checkout', '-qb', 'task/002']);
  await writeFile(path.join(repo, 'feature.txt'), 'feature');
  await git(['add', '-A']);
  await git(['commit', '-qm', 'feature']);
  await git(['checkout', '-q', 'main']);

  const result = await runCardAction(
    {
      repoRoot: repo,
      execScript: async (script, args) => {
        const { stdout, stderr } = await promisify(execFile)(path.join(repo, script), [...args], {
          cwd: repo
        });
        return { code: 0, stdout, stderr };
      },
      async confirm() {
        return true;
      },
      showError() {}
    },
    { action: 'merge', cardId: '002' }
  );
  assert.equal(result.ok, true);
  assert.match(await readFile(cardPath, 'utf8'), /status: *"?merged"?/);
  const log = await git(['log', '--oneline', '-5']);
  assert.match(log.stdout, /\[002\] Merge me/);
});
