import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./helpers/ts-loader.mjs', import.meta.url);
const {
  appCandidates,
  appKnowsWorkspace,
  detectDshApp,
  lockedSessionMessage,
  resolveWorkspaceSync,
  syncDiagnostics,
  syncStateChanged,
  syncStateLabel,
  syncStatusText,
  workspaceStoragePath
} = await import('../extension/src/workspace/sync.ts');
const { applySyncStatus } = await import('../extension/src/workspace/syncStatus.ts');
const { mergeSessionSources } = await import('../extension/src/sessions/merge.ts');

const base = {
  runtimeAvailable: true,
  runtimeSource: 'path',
  runtimeVersion: '0.2.2-rc.1',
  appInstalled: false,
  appWorkspace: false,
  storedSessionCount: 0,
  activeLocked: false,
  storagePath: '/home/u/.dsh/sessions/--repo--'
};

test('#030: состояния synced/standalone/offline/locked по §16.1', () => {
  assert.equal(resolveWorkspaceSync(base).state, 'standalone');
  assert.equal(
    resolveWorkspaceSync({ ...base, appInstalled: true, appWorkspace: true }).state,
    'synced'
  );
  assert.equal(
    resolveWorkspaceSync({ ...base, runtimeAvailable: false, storedSessionCount: 3 }).state,
    'offline'
  );
  assert.equal(
    resolveWorkspaceSync({
      ...base,
      appInstalled: true,
      appWorkspace: true,
      activeLocked: true
    }).state,
    'locked',
    'занятая сессия важнее synced'
  );
  assert.equal(
    resolveWorkspaceSync({ ...base, appInstalled: true, appWorkspace: false }).state,
    'standalone',
    'приложение есть, но папки нет — свой рантайм'
  );
});

test('#030: путь хранилища кодируется как cwd DSH', () => {
  assert.equal(
    workspaceStoragePath('/home/u/', '/repo/FirstOne'),
    '/home/u/.dsh/sessions/--repo-FirstOne--'
  );
  assert.equal(workspaceStoragePath('/home/u', '/a/b/'), '/home/u/.dsh/sessions/--a-b---');
});

test('#030: статус-бар и диагностика показывают источник/версию/хранилище', () => {
  assert.equal(syncStatusText('synced'), 'DSH · synced with app');
  assert.equal(syncStatusText('standalone'), 'DSH · standalone');
  assert.equal(syncStatusText('offline'), 'DSH · offline');
  assert.equal(syncStatusText('locked'), 'DSH · locked · read-only');
  assert.match(syncStateLabel('synced'), /синхронизировано/);
  assert.match(syncStateLabel('offline'), /офлайн/);

  const snapshot = resolveWorkspaceSync({
    ...base,
    appInstalled: true,
    appWorkspace: true,
    activeLocked: true
  });
  const text = syncDiagnostics(snapshot);
  assert.match(text, /Состояние: locked/);
  assert.match(text, /Приложение DSH: установлено/);
  assert.match(text, /Рантайм: path/);
  assert.match(text, /Версия рантайма: 0\.2\.2-rc\.1/);
  assert.match(text, /Хранилище сессий: /);
  assert.match(text, /read-only/);
  assert.equal(
    syncDiagnostics(resolveWorkspaceSync({ ...base, runtimeAvailable: false })).includes(
      'read-only'
    ),
    false
  );
});

test('#030: уведомление только при реальной смене состояния', () => {
  assert.equal(syncStateChanged(undefined, 'synced'), false, 'старт без уведомления');
  assert.equal(syncStateChanged('synced', 'synced'), false);
  assert.equal(syncStateChanged('synced', 'offline'), true);
  assert.equal(syncStateChanged('locked', 'synced'), true);
});

test('#030: applySyncStatus обновляет индикатор и команду диагностики', () => {
  const item = {
    text: '',
    tooltip: '',
    command: '',
    shown: 0,
    show() {
      this.shown += 1;
    }
  };
  const snapshot = resolveWorkspaceSync(base);
  applySyncStatus(item, snapshot, 'dsh.sync.diagnostics');
  assert.equal(item.text, 'DSH · standalone');
  assert.equal(item.command, 'dsh.sync.diagnostics');
  assert.match(String(item.tooltip), /Версия: 0\.2\.2-rc\.1/);
  assert.equal(item.shown, 1);
});

test('#030: app-детект читает реестр воркспейсов и сравнивает пути', async () => {
  const candidates = appCandidates({ platform: 'darwin', localAppData: undefined });
  assert.ok(candidates.includes('/Applications/DeepSeek Harness.app'));
  assert.deepEqual(appCandidates({ platform: 'win32', localAppData: 'C:/Users/u/AppData/Local' }), [
    '/Applications/DeepSeek Harness.app',
    '/Applications/DSH.app',
    'C:/Users/u/AppData/Local/Programs/DeepSeek Harness/DSH.exe'
  ]);

  const ports = {
    homeDirectory: '/home/u',
    platform: 'darwin',
    // .app — каталог: проверяется существование, а не isFile.
    exists: async (filePath) => filePath === '/Applications/DeepSeek Harness.app',
    readDir: async () => ['a.json', 'broken.json', 'readme.txt'],
    readFile: async (filePath) => {
      if (filePath.endsWith('a.json')) {
        return JSON.stringify({ path: '/repo/FirstOne/' });
      }
      throw new Error('bad json');
    }
  };
  const app = await detectDshApp(ports);
  assert.equal(app.installed, true);
  assert.deepEqual(app.workspaces, ['/repo/FirstOne']);
  assert.equal(appKnowsWorkspace(app.workspaces, '/repo/FirstOne/'), true);
  assert.equal(appKnowsWorkspace(app.workspaces, '/repo/Other'), false);

  const missing = await detectDshApp({ ...ports, exists: async () => false });
  assert.deepEqual(missing, { installed: false, workspaces: [] });

  // macOS: .app — каталог; раньше isFile() давал false и synced был недостижим.
  const macApp = await detectDshApp({
    ...ports,
    exists: async (filePath) => filePath === '/Applications/DeepSeek Harness.app'
  });
  assert.equal(macApp.installed, true);
  const synced = resolveWorkspaceSync({
    ...base,
    appInstalled: macApp.installed,
    appWorkspace: appKnowsWorkspace(macApp.workspaces, '/repo/FirstOne')
  });
  assert.equal(synced.state, 'synced');
});

test('#030: locked-сессия не теряет lock при слиянии с ACP', () => {
  const merged = mergeSessionSources(
    [{ id: 'session-1', workspaceId: 'ws', title: 'ACP', updatedAt: '2026-11-17T10:00:00Z' }],
    [
      {
        id: '1',
        workspaceId: 'ws',
        title: 'Store',
        updatedAt: '2026-11-17T09:00:00Z',
        locked: true
      }
    ],
    '1'
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].locked, true, 'lock из хранилища сохраняется');
  assert.match(lockedSessionMessage(true) ?? '', /read-only/);
  assert.equal(lockedSessionMessage(false), null);
});
