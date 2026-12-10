import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';

register('./helpers/ts-loader.mjs', import.meta.url);
const { detectEnvironment, needsOnboarding } = await import(
  '../extension/src/onboarding/detect.ts'
);
const { OnboardingController } = await import(
  '../extension/src/onboarding/onboardingController.ts'
);

const WS = '/repo/FirstOne';
const HOME = '/home/user';

function ports(overrides = {}) {
  return {
    workspacePath: WS,
    homeDirectory: HOME,
    pinnedVersion: '0.2.2-rc.1',
    isFile: () => false,
    which: () => null,
    ...overrides
  };
}

test('сценарий app+workspace: приложение знает папку, рантайм из setting', async () => {
  const state = await detectEnvironment(
    ports({
      settingPath: '/opt/dsh',
      isFile: (file) => file === '/opt/dsh',
      app: { installed: true, workspaces: [WS] }
    })
  );
  assert.equal(state.scenario, 'app+workspace');
  assert.equal(state.runtime.source, 'setting');
  assert.equal(state.appWorkspace, true);
  assert.equal(needsOnboarding(state), false);
});

test('сценарий app без папки: приложение есть, PATH-рантайм', async () => {
  const state = await detectEnvironment(
    ports({
      which: (name) => (name === 'dsh' ? '/usr/local/bin/dsh' : null),
      app: { installed: true, workspaces: ['/other'] }
    })
  );
  assert.equal(state.scenario, 'app');
  assert.equal(state.runtime.source, 'path');
  assert.equal(state.appWorkspace, false);
});

test('сценарий cli: PATH-рантайм без приложения', async () => {
  const state = await detectEnvironment(
    ports({ which: (name) => (name === 'dsh' ? '/usr/local/bin/dsh' : null) })
  );
  assert.equal(state.scenario, 'cli');
  assert.equal(state.runtime.source, 'path');
  assert.equal(needsOnboarding(state), false);
});

test('сценарий missing: ничего нет → онбординг, npx только в диагностике', async () => {
  const state = await detectEnvironment(ports());
  assert.equal(state.scenario, 'missing');
  assert.equal(state.runtime, null);
  assert.equal(needsOnboarding(state), true);
  assert.ok(state.candidates.some((candidate) => candidate.source === 'npx'));
  assert.ok(!state.candidates.some((candidate) => candidate.reason === undefined));
});

test('setting с несуществующим путём: fallback запрещён → missing', async () => {
  const state = await detectEnvironment(
    ports({
      settingPath: '/nope/dsh',
      isFile: () => false,
      which: () => '/usr/local/bin/dsh'
    })
  );
  assert.equal(state.scenario, 'missing');
  assert.equal(state.runtime, null);
  assert.match(state.candidates[0].reason ?? '', /fallback запрещён/);
});

test('bundled: рантайм расширения раньше PATH', async () => {
  const bundled = `${HOME}/.dsh/runtime/bin/dsh`;
  const state = await detectEnvironment(
    ports({
      bundledPath: bundled,
      isFile: (file) => file === bundled,
      which: () => '/usr/local/bin/dsh'
    })
  );
  assert.equal(state.scenario, 'bundled');
  assert.equal(state.runtime.source, 'bundled');
});

function harness({ detect, actions: initialActions = [], install, savePath, picked = '/picked/dsh' } = {}) {
  const actions = [...initialActions];
  const logs = [];
  let settings = null;
  let restarts = 0;
  const controller = new OnboardingController({
    detect,
    ui: {
      async ask() {
        return actions.shift() ?? 'dismiss';
      },
      async askPath() {
        return picked;
      },
      showProgress: (message) => logs.push(`progress:${message}`),
      showError: (message) => logs.push(`error:${message}`),
      showInfo: (message) => logs.push(`info:${message}`)
    },
    installRuntime: async () => (install === undefined ? '/runtime/dsh' : install()),
    saveExecutablePath: async (value) => {
      settings = value;
      savePath?.(value);
    },
    restartRuntime: async () => {
      restarts += 1;
    },
    openDocs: async () => {
      logs.push('docs');
    },
    log: (line) => logs.push(line)
  });
  return { controller, actions, logs, getSettings: () => settings, getRestarts: () => restarts };
}

test('missing: показ онбординга, установка и повторный успешный детект', async () => {
  let installed = false;
  const detect = async () => {
    if (installed) {
      return {
        scenario: 'bundled',
        runtime: { source: 'bundled', command: '/runtime/dsh' },
        appInstalled: false,
        appWorkspace: false,
        candidates: [],
        diagnostics: []
      };
    }
    return {
      scenario: 'missing',
      runtime: null,
      appInstalled: false,
      appWorkspace: false,
      candidates: [],
      diagnostics: ['нет рантайма']
    };
  };
  const { controller, logs, getRestarts } = harness({
    detect,
    actions: ['install'],
    install: () => {
      installed = true;
      return '/runtime/dsh';
    }
  });
  const state = await controller.ensure();
  assert.equal(state.scenario, 'bundled');
  assert.equal(controller.state.scenario, 'bundled');
  assert.equal(logs.some((line) => line.startsWith('progress:')), true);
  assert.equal(logs.some((line) => line.startsWith('info:')), true);
  assert.equal(getRestarts(), 1, 'после установки ACP-мост перезапускается');
});

test('«Указать путь» сохраняет настройку и прекращает онбординг', async () => {
  let detected = false;
  const detect = async () => {
    if (detected) {
      return {
        scenario: 'cli',
        runtime: { source: 'setting', command: '/picked/dsh' },
        appInstalled: false,
        appWorkspace: false,
        candidates: [],
        diagnostics: []
      };
    }
    return {
      scenario: 'missing',
      runtime: null,
      appInstalled: false,
      appWorkspace: false,
      candidates: [],
      diagnostics: []
    };
  };
  const { controller, getSettings, getRestarts } = harness({
    detect,
    actions: ['path'],
    savePath: () => {
      detected = true;
    }
  });
  const result = await controller.ensure();
  assert.equal(getSettings(), '/picked/dsh');
  assert.equal(result.scenario, 'cli');
  assert.equal(getRestarts(), 1, 'после указания пути ACP-мост перезапускается');
});

test('rerun пересматривает окружение', async () => {
  let calls = 0;
  const detect = async () => {
    calls += 1;
    return {
      scenario: 'cli',
      runtime: { source: 'path', command: '/usr/bin/dsh' },
      appInstalled: false,
      appWorkspace: false,
      candidates: [],
      diagnostics: []
    };
  };
  const { controller, getRestarts } = harness({ detect });
  await controller.ensure();
  assert.equal(calls, 1);
  await controller.rerun();
  assert.equal(calls, 2);
  assert.equal(getRestarts(), 0, 'уже рабочий рантайм не перезапускается зря');
});

test('дефолтный dsh.executablePath=dsh не блокирует bundled', async () => {
  const bundled = `${HOME}/.dsh/runtime/bin/dsh`;
  const state = await detectEnvironment(
    ports({
      settingPath: 'dsh',
      bundledPath: bundled,
      isFile: (file) => file === bundled,
      which: () => null
    })
  );
  assert.equal(state.scenario, 'bundled');
  assert.equal(state.runtime.source, 'bundled');
  assert.ok(state.diagnostics.some((line) => /дефолт/.test(line)));
});

test('явный несуществующий setting всё ещё запрещает fallback', async () => {
  const state = await detectEnvironment(
    ports({
      settingPath: 'my-dsh',
      which: () => null,
      bundledPath: `${HOME}/.dsh/runtime/bin/dsh`,
      isFile: (file) => file.endsWith('/runtime/bin/dsh')
    })
  );
  assert.equal(state.scenario, 'missing');
  assert.equal(state.runtime, null);
});
