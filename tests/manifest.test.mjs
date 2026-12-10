import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionRoot = path.join(repoRoot, 'extension');

const manifest = JSON.parse(
  await readFile(path.join(extensionRoot, 'package.json'), 'utf8')
);

/** Команды из §10 спецификации: id → отображаемый заголовок (category + title). */
const expectedCommands = {
  'dsh.newSession': 'DSH: New Session',
  'dsh.switchWorkspace': 'DSH: Switch Workspace',
  'dsh.reloadContext': 'DSH: Reload Context',
  'dsh.openTaskBoard': 'DSH: Open Task Board',
  'dsh.stopAgent': 'DSH: Stop Agent',
  'dsh.showContextInspector': 'DSH: Show Context Inspector',
  'dsh.resumeLastSession': 'DSH: Resume Last Session',
  'dsh.openSettings': 'DSH: Open Settings'
};

/**
 * Служебные команды вне §10 (добавляются задачами по мере надобности):
 * id → заголовок. Сейчас — GC реестра воркспейсов (#003).
 */
const extraCommands = {
  'dsh.pruneWorkspaces': 'DSH: Prune Workspaces',
  // #028: автономная установка pinned-рантайма.
  'dsh.installRuntime': 'DSH: Install Runtime',
  // #030: открыть занятую сессию в приложении DSH.
  'dsh.sessions.openInApp': 'DSH: Open Session in DSH App',
  // #030: диагностика синхронизации воркспейса.
  'dsh.sync.diagnostics': 'DSH: Sync Diagnostics',
  // #022: панель Sessions и её действия.
  'dsh.sessions.create': 'DSH: Create Session',
  'dsh.sessions.refresh': 'DSH: Refresh Sessions',
  'dsh.sessions.select': 'DSH: Make Session Active',
  'dsh.sessions.resume': 'DSH: Resume Session',
  'dsh.sessions.stop': 'DSH: Stop Session',
  'dsh.sessions.rename': 'DSH: Rename Session',
  'dsh.sessions.delete': 'DSH: Delete Session',
  'dsh.sessions.openTranscript': 'DSH: Open Transcript',
  'dsh.sessions.openPanel': 'DSH: Open Sessions Panel',
  // #040: поиск и переключатель «сессии ролей».
  'dsh.sessions.search': 'DSH: Поиск сессий',
  'dsh.sessions.toggleRoles': 'DSH: Показать/Скрыть сессии ролей',
  // #012: выбор primary в multi-root.
  'dsh.choosePrimaryWorkspace': 'DSH: Choose Primary Workspace',
  'dsh.openChat': 'DSH: Open Chat',
  'dsh.showBoard': 'DSH: Показать доску',
  // #010: откат последней правки DiffService.
  'dsh.revertLastEdit': 'DSH: Revert Last Edit',
  // #029: онбординг/детект рантайма.
  'dsh.setupRuntime': 'DSH: Setup Runtime',
  // #014: read-only Kanban-панель.
  'dsh.kanban.refresh': 'DSH: Refresh Kanban',
  'dsh.kanban.openCard': 'DSH: Open Kanban Card',
  'dsh.kanban.openBoard': 'DSH: Открыть Kanban-доску',
  // #015: отправка диагностики агенту.
  'dsh.reportDiagnostics': 'DSH: Report Diagnostics',
  // #033: перенос DSH в правую панель/фокус.
  'dsh.openRight': 'DSH: Открыть справа'
};

/** Настройки из §9 спецификации: ключ → тип и значение по умолчанию. */
const expectedSettings = {
  'dsh.executablePath': { type: 'string', default: 'dsh' },
  // Не из §9: профиль рантайма (#021), по умолчанию automation-only ACP.
  'dsh.profile': { type: 'string', default: 'acp' },
  // Не из §9: таймаут initialize (#039), холодный старт больше 30 с.
  'dsh.runtime.initializeTimeoutMs': { type: 'number', default: 90000 },
  // #028: источник и контрольная сумма архива рантайма.
  'dsh.runtime.downloadUrl': { type: 'string', default: '' },
  'dsh.runtime.checksum': { type: 'string', default: '' },
  'dsh.autoStart': { type: 'boolean', default: true },
  'dsh.defaultModel': { type: 'string', default: 'deepseek-chat' },
  'dsh.sandboxMode': {
    type: 'string',
    default: 'workspace-write',
    values: ['read-only', 'workspace-write', 'danger-full-access']
  },
  'dsh.approvalPolicy': {
    type: 'string',
    default: 'ask',
    values: ['ask', 'auto', 'never']
  },
  'dsh.context.autoReload': { type: 'boolean', default: true },
  'dsh.context.maxBytes': { type: 'number', default: 262144 },
  'dsh.workspace.registryPath': { type: 'string', default: '~/.dsh/workspaces' },
  // Не из §9: срок хранения записей реестра воркспейсов (#003), 90 дней.
  'dsh.workspace.keepDays': { type: 'number', default: 90 },
  // Не из §9: grace period смены папки (#011), 10 минут.
  'dsh.workspace.graceMinutes': { type: 'number', default: 10 },
  'dsh.primaryWorkspace': { type: 'string', default: '' },
  'dsh.models': { type: 'array', default: [] },
  'dsh.kanban.enabled': { type: 'boolean', default: true },
  // Не из §9: источник установки плагина Kanban (#042).
  'dsh.kanban.pluginPath': { type: 'string', default: '' },
  'dsh.kanban.pluginPackage': { type: 'string', default: '' },
  // Не из §9: фильтр панели Sessions (#040).
  'dsh.sessions.filter': {
    type: 'string',
    default: 'mine',
    values: ['mine', 'all', 'roles-only']
  },
  // Не из §9: поведение большого чата (#032).
  'dsh.chat.editorOpen': {
    type: 'string',
    default: 'onSessionSelect',
    values: ['onSessionSelect', 'always', 'manual']
  },
  'dsh.telemetry.enabled': { type: 'boolean', default: false }
};

test('манифест: обязательные поля расширения', () => {
  assert.equal(manifest.name, 'dsh-vscode');
  assert.equal(typeof manifest.publisher, 'string');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.main, './dist/extension.js');
  assert.match(manifest.engines.vscode, /^\^\d+\.\d+\.\d+$/);
  assert.deepEqual(manifest.activationEvents, ['onStartupFinished']);
});

test('манифест: @types/vscode не новее engines.vscode', () => {
  // vsce отвергает пакет, если типы новее заявленного движка.
  const typesRange = manifest.devDependencies['@types/vscode'];
  assert.ok(typesRange, 'в devDependencies должен быть @types/vscode');
  const version = (range) => range.replace(/^[~^]/, '');
  assert.equal(version(typesRange), version(manifest.engines.vscode));
});

test('манифест: команды соответствуют §10 спецификации', () => {
  const commands = manifest.contributes.commands;
  const actual = Object.fromEntries(
    commands.map((command) => [command.command, `${command.category}: ${command.title}`])
  );

  // Все команды §10 на месте с правильными заголовками.
  for (const [id, title] of Object.entries(expectedCommands)) {
    assert.equal(actual[id], title, `команда ${id}`);
  }
  // Сверх §10 допустимы только известные служебные команды.
  for (const [id, title] of Object.entries(actual)) {
    if (!(id in expectedCommands)) {
      assert.equal(title, extraCommands[id], `неизвестная команда ${id}`);
    }
  }
  assert.equal(
    commands.length,
    Object.keys(expectedCommands).length + Object.keys(extraCommands).length,
    'лишние команды должны быть перечислены в extraCommands'
  );
});

test('манифест: настройки соответствуют §9 спецификации', () => {
  const properties = manifest.contributes.configuration.properties;

  assert.deepEqual(Object.keys(properties).sort(), Object.keys(expectedSettings).sort());
  for (const [key, expected] of Object.entries(expectedSettings)) {
    const property = properties[key];
    assert.equal(property.type, expected.type, `${key}: тип`);
    assert.deepEqual(property.default, expected.default, `${key}: значение по умолчанию`);
    if (expected.values !== undefined) {
      assert.deepEqual(property.enum, expected.values, `${key}: допустимые значения`);
    }
  }
});
