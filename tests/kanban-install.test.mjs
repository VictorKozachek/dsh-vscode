import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildKanbanInstallCommand,
  cloneKanbanRepository,
  installKanbanPlugin,
  quoteCommandArg,
  resolveKanbanInstallPlan,
  verifyKanbanPackageJson
} from '../extension/src/views/kanbanPlugin.ts';

const PLUGINS_DIR = '/tmp/dsh-vscode-storage/plugins';

test('#042: команда установки — профиль и локальный путь из настроек', () => {
  assert.equal(
    buildKanbanInstallCommand('acp', '/Users/me/dsh-kanban/dsh-kanban'),
    'dsh plugin --profile acp add /Users/me/dsh-kanban/dsh-kanban'
  );
  assert.equal(
    quoteCommandArg('/Users/me/my plugins/dsh-kanban'),
    "'/Users/me/my plugins/dsh-kanban'"
  );
  assert.equal(quoteCommandArg("a'b"), "'a'\\''b'");

  const plan = resolveKanbanInstallPlan({
    profile: 'acp',
    homeDirectory: '/Users/me',
    pluginPath: '~/projects/dsh-kanban/dsh-kanban',
    pluginsDirectory: PLUGINS_DIR
  });
  assert.equal(plan.kind, 'ready');
  assert.equal(plan.plan.source, 'path');
  assert.equal(plan.plan.target, '/Users/me/projects/dsh-kanban/dsh-kanban');
  assert.match(plan.plan.command, /dsh plugin --profile acp add/);
  assert.equal(plan.plan.needsClone, undefined);
});

test('#042: чужой npm-пакет не ставим, другой опубликованный — можно', () => {
  for (const foreign of ['dsh-kanban', '@deepseek-ai/dsh-kanban']) {
    const plan = resolveKanbanInstallPlan({
      profile: 'acp',
      homeDirectory: '/Users/me',
      pluginPackage: foreign,
      pluginsDirectory: PLUGINS_DIR
    });
    assert.equal(plan.kind, 'error');
    assert.match(plan.message, /чужой/);
    assert.match(plan.message, /pluginPath/);
  }

  const ours = resolveKanbanInstallPlan({
    profile: 'acp',
    homeDirectory: '/Users/me',
    pluginPackage: '@victorkozachek/dsh-kanban',
    pluginsDirectory: PLUGINS_DIR
  });
  assert.equal(ours.kind, 'ready');
  assert.equal(ours.plan.source, 'package');
  assert.equal(ours.plan.target, '@victorkozachek/dsh-kanban');
});

test('#042: без пути и пакета — предложение клонировать наш GitHub', () => {
  const plan = resolveKanbanInstallPlan({
    profile: 'acp',
    homeDirectory: '/Users/me',
    pluginsDirectory: PLUGINS_DIR
  });
  assert.equal(plan.kind, 'ready');
  assert.equal(plan.plan.source, 'github');
  assert.equal(plan.plan.needsClone, true);
  assert.equal(plan.plan.target, '/tmp/dsh-vscode-storage/plugins/dsh-kanban/dsh-kanban');
  assert.match(plan.plan.command, /dsh plugin --profile acp add/);
});

test('#042: package.json чужого плагина отклоняется, наш — принимается', () => {
  assert.equal(verifyKanbanPackageJson('{not json').ok, false);
  assert.equal(
    verifyKanbanPackageJson(JSON.stringify({ name: 'other-plugin' })).ok,
    false
  );
  assert.equal(
    verifyKanbanPackageJson(
      JSON.stringify({
        name: 'dsh-kanban',
        repository: 'https://github.com/someone/dsh-kanban'
      })
    ).ok,
    false
  );
  const ours = verifyKanbanPackageJson(
    JSON.stringify({
      name: 'dsh-kanban',
      repository: { type: 'git', url: 'git+https://github.com/VictorKozachek/dsh-kanban.git' }
    })
  );
  assert.equal(ours.ok, true);
  assert.match(ours.repository ?? '', /VictorKozachek/);

  const localWithoutRepository = verifyKanbanPackageJson(JSON.stringify({ name: 'dsh-kanban' }));
  assert.equal(localWithoutRepository.ok, true);
  assert.match(localWithoutRepository.reason ?? '', /repository/);
});

test('#042: install запускает dsh plugin add и возвращает вывод/команду', async () => {
  const calls = [];
  const output = [];
  const result = await installKanbanPlugin({
    profile: 'acp',
    target: '/Users/me/dsh-kanban/dsh-kanban',
    executable: '/opt/homebrew/bin/dsh',
    env: { PATH: '/usr/bin' },
    timeoutMs: 5000,
    onOutput: (chunk) => output.push(chunk),
    run: async (options) => {
      calls.push(options);
      options.onOutput?.('dependencies:\n+ dsh-kanban link:...\n');
      return {
        ok: true,
        timedOut: false,
        code: 0,
        signal: null,
        stdout: 'dependencies:\n+ dsh-kanban link:...\n',
        stderr: ''
      };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.command, '/opt/homebrew/bin/dsh plugin --profile acp add /Users/me/dsh-kanban/dsh-kanban');
  assert.deepEqual(calls[0].args, [
    'plugin',
    '--profile',
    'acp',
    'add',
    '/Users/me/dsh-kanban/dsh-kanban'
  ]);
  assert.equal(calls[0].timeoutMs, 5000);
  assert.match(output.join(''), /\$ .*dsh plugin/);
  assert.match(result.output, /dsh-kanban link/);
});

test('#042: ошибка и таймаут установки доходят до UI-диалога', async () => {
  const failed = await installKanbanPlugin({
    profile: 'acp',
    target: 'dsh-kanban',
    executable: 'dsh',
    env: {},
    run: async () => ({
      ok: false,
      timedOut: false,
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'ERR_PNPM_FETCH_404',
      error: 'Command failed with exit code 1'
    })
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.timedOut, false);
  assert.match(failed.error ?? '', /exit code 1/);
  assert.match(failed.output, /404/);

  const timedOut = await installKanbanPlugin({
    profile: 'acp',
    target: 'dsh-kanban',
    executable: 'dsh',
    env: {},
    run: async () => ({
      ok: false,
      timedOut: true,
      code: null,
      signal: 'SIGTERM',
      stdout: '',
      stderr: '',
      error: 'Command timed out'
    })
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);
});

test('#042: clone переиспользует уже склонированный репозиторий', async () => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const cloneRoot = await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-clone-'));
  await mkdir(path.join(cloneRoot, 'dsh-kanban'), { recursive: true });
  await writeFile(
    path.join(cloneRoot, 'dsh-kanban', 'package.json'),
    JSON.stringify({ name: 'dsh-kanban' })
  );
  let ran = false;
  const result = await cloneKanbanRepository({
    cloneRoot,
    env: {},
    run: async () => {
      ran = true;
      return { ok: true, timedOut: false, code: 0, signal: null, stdout: '', stderr: '' };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(ran, false, 'git clone не запускается повторно');
});
