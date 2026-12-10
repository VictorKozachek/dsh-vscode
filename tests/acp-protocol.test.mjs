import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AcpUnsupportedMethodError,
  findModelOptionValue,
  mapAcpNotification,
  mapCreateResult,
  mapListResult,
  mapPromptOutcome,
  mapResumeResult,
  parseModelConfigOptions,
  toAcpCall
} from '../extension/src/runtime/acpProtocol.ts';

const CWD = '/repo';

test('наши методы → вызовы ACP', () => {
  assert.deepEqual(toAcpCall('session.list', {}, CWD), {
    method: 'session/list',
    params: { cwd: CWD }
  });
  assert.deepEqual(toAcpCall('session.create', { workspaceId: 'ws' }, CWD), {
    method: 'session/new',
    params: { cwd: CWD, mcpServers: [] }
  });
  assert.deepEqual(toAcpCall('session.resume', { sessionId: 'sess-1' }, CWD), {
    method: 'session/resume',
    params: { sessionId: 'sess-1', cwd: CWD, mcpServers: [] }
  });
  assert.deepEqual(toAcpCall('turn.start', { sessionId: 'sess-1', input: 'привет' }, CWD), {
    method: 'session/prompt',
    params: { sessionId: 'sess-1', prompt: [{ type: 'text', text: 'привет' }] }
  });
  const cancel = toAcpCall('turn.cancel', { sessionId: 'sess-1', turnId: 't1' }, CWD);
  assert.equal(cancel.method, 'session/cancel');
  assert.equal(cancel.notification, true);
});

test('неподдержанные методы — понятная ошибка, ping локальный', () => {
  for (const method of ['tools.invoke', 'approval.resolve', 'context.reload']) {
    assert.throws(
      () => toAcpCall(method, {}, CWD),
      (error) => error instanceof AcpUnsupportedMethodError
    );
  }
  assert.equal(toAcpCall('workspace.ping', {}, CWD), null);
});

test('результаты ACP → наши результаты', () => {
  assert.deepEqual(
    mapListResult(
      {
        sessions: [
          { sessionId: 'sess-1', cwd: CWD, title: 'Первая', updatedAt: '2026-11-09T10:00:00.000Z' },
          { sessionId: 'sess-2', cwd: CWD },
          { cwd: CWD }
        ]
      },
      'ws-1',
      CWD,
      '2026-11-09T12:00:00.000Z'
    ),
    {
      sessions: [
        {
          id: 'sess-1',
          workspaceId: 'ws-1',
          title: 'Первая',
          updatedAt: '2026-11-09T10:00:00.000Z'
        },
        { id: 'sess-2', workspaceId: 'ws-1', updatedAt: '2026-11-09T12:00:00.000Z' }
      ]
    }
  );

  assert.deepEqual(mapCreateResult({ sessionId: 'sess-9' }, '2026-11-09T12:00:00.000Z'), {
    sessionId: 'sess-9',
    createdAt: '2026-11-09T12:00:00.000Z'
  });
  assert.throws(() => mapCreateResult({}, '2026-11-09T12:00:00.000Z'));

  assert.deepEqual(
    mapResumeResult({ configOptions: [] }, 'sess-1', 'ws-1', '2026-11-09T12:00:00.000Z'),
    { session: { id: 'sess-1', workspaceId: 'ws-1', updatedAt: '2026-11-09T12:00:00.000Z' } }
  );
});

test('результат prompt → turn.done', () => {
  assert.deepEqual(mapPromptOutcome('sess-1', 'turn-1', { stopReason: 'end_turn' }), {
    event: 'turn.done',
    payload: { sessionId: 'sess-1', turnId: 'turn-1', finishReason: 'stop' }
  });
  assert.equal(
    mapPromptOutcome('s', 't', { stopReason: 'cancelled' }).payload.finishReason,
    'cancelled'
  );
  assert.equal(mapPromptOutcome('s', 't', { stopReason: 'refusal' }).payload.finishReason, 'error');
});

test('session/update → токены и tool-события', () => {
  assert.deepEqual(
    mapAcpNotification('session/update', {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'при' } }
    }),
    { event: 'token', payload: { sessionId: 'sess-1', turnId: 'sess-1', text: 'при' } }
  );

  assert.deepEqual(
    mapAcpNotification('session/update', {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: 'read_file',
        rawInput: { path: 'a.ts' }
      }
    }),
    {
      event: 'tool.call',
      payload: {
        sessionId: 'sess-1',
        callId: 'c1',
        name: 'read_file',
        arguments: { path: 'a.ts' }
      }
    }
  );

  assert.deepEqual(
    mapAcpNotification('session/update', {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', title: 'boom' }
    }),
    {
      event: 'tool.result',
      payload: { sessionId: 'sess-1', callId: 'c1', ok: false, error: 'boom' }
    }
  );

  assert.equal(
    mapAcpNotification('session/update', {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'думаю' } }
    }),
    null
  );
  assert.equal(mapAcpNotification('other/method', {}), null);
});

test('ACP-методы в protocol/ совпадают с маппингом рантайма', async () => {
  const { ACP_METHODS } = await import('../protocol/src/acp.ts');

  assert.equal(toAcpCall('session.list', {}, CWD).method, ACP_METHODS.sessionList);
  assert.equal(toAcpCall('session.create', {}, CWD).method, ACP_METHODS.sessionNew);
  assert.equal(
    toAcpCall('session.resume', { sessionId: 's' }, CWD).method,
    ACP_METHODS.sessionResume
  );
  assert.equal(toAcpCall('turn.start', { sessionId: 's', input: 'x' }, CWD).method, ACP_METHODS.sessionPrompt);
  assert.equal(
    toAcpCall('turn.cancel', { sessionId: 's', turnId: 't' }, CWD).method,
    ACP_METHODS.sessionCancel
  );
  assert.equal(ACP_METHODS.initialize, 'initialize');
  assert.equal(ACP_METHODS.sessionUpdate, 'session/update');
  assert.equal(ACP_METHODS.requestPermission, 'session/request_permission');
});

test('session.create передаёт model/preset/sandbox/approval в ACP', () => {
  const call = toAcpCall(
    'session.create',
    {
      workspaceId: 'ws',
      model: 'deepseek-v4',
      preset: 'worker',
      sandbox: 'danger-full-access',
      approval: 'never'
    },
    CWD
  );
  assert.deepEqual(call.params, {
    cwd: CWD,
    mcpServers: [],
    model: 'deepseek-v4',
    preset: 'worker',
    sandbox: 'danger-full-access',
    approval: 'never'
  });
});


const MODEL_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: JSON.stringify(['deepseek-official', 'deepseek-v4-flash']),
    options: [
      {
        group: 'deepseek-official',
        name: 'DeepSeek',
        options: [
          { value: JSON.stringify(['deepseek-official', 'deepseek-v4-flash']), name: 'deepseek-v4-flash' },
          { value: JSON.stringify(['deepseek-official', 'deepseek-chat']), name: 'deepseek-chat' }
        ]
      }
    ]
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [{ value: 'high', name: 'High' }]
  }
];

test('#041: configOptions → текущая модель и список моделей', () => {
  const info = parseModelConfigOptions(MODEL_CONFIG_OPTIONS);
  assert.equal(info.current, 'deepseek-v4-flash');
  assert.deepEqual(info.models, ['deepseek-v4-flash', 'deepseek-chat']);

  // provider/model объектом и плоским списком без групп
  const objectValue = parseModelConfigOptions([
    {
      id: 'model',
      category: 'model',
      currentValue: { provider: 'deepseek-official', model: 'deepseek-flash' },
      options: [{ value: 'deepseek-flash', name: 'deepseek-flash' }]
    }
  ]);
  assert.equal(objectValue.current, 'deepseek-flash');
  assert.deepEqual(objectValue.models, ['deepseek-flash']);

  // нет model-опции — пусто, без выдумок
  assert.deepEqual(parseModelConfigOptions([{ id: 'reasoning_effort' }]), { models: [] });
  assert.deepEqual(parseModelConfigOptions(undefined), { models: [] });
});

test('#041: выбранная модель → значение для session/set_config_option', () => {
  assert.equal(
    findModelOptionValue(MODEL_CONFIG_OPTIONS, 'deepseek-chat'),
    JSON.stringify(['deepseek-official', 'deepseek-chat'])
  );
  assert.equal(findModelOptionValue(MODEL_CONFIG_OPTIONS, 'DEEPSEEK-CHAT'), findModelOptionValue(MODEL_CONFIG_OPTIONS, 'deepseek-chat'));
  assert.equal(findModelOptionValue(MODEL_CONFIG_OPTIONS, 'ghost'), undefined);
  assert.equal(findModelOptionValue([], 'deepseek-chat'), undefined);
});
