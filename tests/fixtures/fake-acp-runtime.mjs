#!/usr/bin/env node
/**
 * Фейковый ACP-рантайм для интеграционных тестов #021.
 *
 * Говорит по NDJSON JSON-RPC, как `dsh --profile acp`: initialize,
 * session/list, session/new, session/resume, session/close, session/prompt,
 * session/cancel. Поведение настраивается переменными окружения:
 * - FAKE_ACP_CRASH_FILE — путь-маркер: первый session/list пишет маркер и
 *   роняет процесс (проверка backoff-рестарта);
 * - FAKE_ACP_HANG_PROMPT=1 — prompt не завершается, пока не придёт cancel;
 * - FAKE_ACP_LOG — файл, куда пишутся пришедшие методы (проверка notification).
 * - FAKE_ACP_INIT_DELAY — задержка ответа initialize в мс (таймаут #039);
 * - FAKE_ACP_INIT_SLOW_ONCE_FILE + FAKE_ACP_INIT_SLOW_MS — первый процесс
 *   (пока файла-маркера нет) отвечает на initialize медленно, следующие —
 *   быстро: проверка автоматического повтора после таймаута;
 * - FAKE_ACP_INIT_STDERR — строка в stderr на старте (попадает в ошибку #039);
 * - FAKE_ACP_IGNORE_SIGTERM=1 — процесс игнорирует мягкую остановку (проверка
 *   ветки SIGKILL в повторе initialize #039).
 */

import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const startupStderr = process.env.FAKE_ACP_INIT_STDERR;
if (typeof startupStderr === 'string' && startupStderr !== '') {
  process.stderr.write(`${startupStderr}\n`);
}

const logPath = process.env.FAKE_ACP_LOG;
const modelList = (process.env.FAKE_ACP_MODELS ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter((item) => item !== '');
let currentModel =
  (process.env.FAKE_ACP_MODEL ?? '').trim() !== ''
    ? process.env.FAKE_ACP_MODEL.trim()
    : (modelList[0] ?? '');
let nextSession = 1;
let pendingPrompt;
let pendingPermission;
const pendingRequests = new Map();
const grandchildFile = process.env.FAKE_ACP_GRANDCHILD_PID_FILE;
if (typeof grandchildFile === 'string' && grandchildFile !== '') {
  const grandchild = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { stdio: 'ignore' }
  );
  writeFileSync(grandchildFile, String(grandchild.pid));
}

function logMethod(method) {
  if (typeof logPath === 'string' && logPath !== '') {
    appendFileSync(logPath, `${method}\n`);
  }
}

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

function notify(method, params) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
}

/** ACP `configOptions` с моделями (#041): текущая + плоский список. */
function modelConfigOptions() {
  if (modelList.length === 0) {
    return [];
  }
  const values = modelList.map((model) => ({
    value: JSON.stringify(['fake-provider', model]),
    name: model
  }));
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: JSON.stringify(['fake-provider', currentModel]),
      options: [{ group: 'fake-provider', name: 'Fake', options: values }]
    }
  ];
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '') {
    return;
  }
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  const method = typeof message.method === 'string' ? message.method : '';
  const params = message.params ?? {};
  logMethod(method);

  if (
    message.id !== undefined &&
    pendingRequests.has(message.id) &&
    (message.result !== undefined || message.error !== undefined)
  ) {
    if (typeof logPath === 'string' && logPath !== '') {
      appendFileSync(logPath, `response:${message.id}:${JSON.stringify(message.result ?? message.error)}\n`);
    }
    const resolve = pendingRequests.get(message.id);
    pendingRequests.delete(message.id);
    resolve?.(message.result ?? message.error);
    return;
  }

  if (message.id === 900 && (message.result !== undefined || message.error !== undefined)) {
    if (typeof logPath === 'string' && logPath !== '') {
      appendFileSync(logPath, `response:900:${JSON.stringify(message.result ?? message.error)}\n`);
    }
    const pending = pendingPermission;
    pendingPermission = undefined;
    if (pending !== undefined) {
      pending();
    }
    return;
  }

  switch (method) {
    case 'initialize': {
      if (process.env.FAKE_ACP_INIT_ERROR === '1') {
        respondError(message.id, -32000, 'initialize failed');
        return;
      }
      const sendInit = () => {
        respond(message.id, {
          protocolVersion: 1,
          agentInfo: { name: 'fake-acp', version: '9.9.9' },
          agentCapabilities: { sessionCapabilities: { list: {}, resume: {}, close: {} } },
          authMethods: []
        });
        if (process.env.FAKE_ACP_CRASH_AFTER_INIT === '1') {
          setTimeout(() => process.exit(1), 5);
        }
      };
      let delay = Number(process.env.FAKE_ACP_INIT_DELAY ?? '0');
      const slowOnceFile = process.env.FAKE_ACP_INIT_SLOW_ONCE_FILE;
      if (
        typeof slowOnceFile === 'string' &&
        slowOnceFile !== '' &&
        !existsSync(slowOnceFile)
      ) {
        writeFileSync(slowOnceFile, 'slow');
        const slowOnceMs = Number(process.env.FAKE_ACP_INIT_SLOW_MS ?? '400');
        if (Number.isFinite(slowOnceMs) && slowOnceMs > 0) {
          delay = Math.max(Number.isFinite(delay) ? delay : 0, slowOnceMs);
        }
      }
      if (Number.isFinite(delay) && delay > 0) {
        setTimeout(sendInit, delay);
      } else {
        sendInit();
      }
      return;
    }

    case 'session/list': {
      const crashFile = process.env.FAKE_ACP_CRASH_FILE;
      if (typeof crashFile === 'string' && crashFile !== '' && !existsSync(crashFile)) {
        writeFileSync(crashFile, 'crashed');
        process.exit(1);
      }
      respond(message.id, {
        sessions: [
          {
            sessionId: 'sess-existing',
            cwd: typeof params.cwd === 'string' ? params.cwd : '',
            title: 'существующая сессия',
            updatedAt: '2026-11-09T10:00:00.000Z'
          }
        ]
      });
      return;
    }

    case 'session/new': {
      const sessionId = `sess-${String(nextSession)}`;
      nextSession += 1;
      respond(message.id, { sessionId, configOptions: modelConfigOptions() });
      return;
    }

    case 'session/resume':
      respond(message.id, { configOptions: modelConfigOptions() });
      return;

    case 'session/set_config_option': {
      const value = typeof params.value === 'string' ? params.value : '';
      if (params.configId === 'model' && value !== '') {
        try {
          const parsed = JSON.parse(value);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const model = parsed[parsed.length - 1];
            if (typeof model === 'string' && model !== '') {
              currentModel = model;
            }
          }
        } catch {
          currentModel = value;
        }
      }
      respond(message.id, { configOptions: modelConfigOptions() });
      return;
    }

    case 'session/close':
      respond(message.id, {});
      return;

    case 'diagnostics/report':
      respond(message.id, { accepted: true });
      return;

    case 'session/prompt': {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
      const finish = (stopReason) => {
        respond(message.id, { stopReason });
      };
      const inputText =
        Array.isArray(params.prompt) && typeof params.prompt[0]?.text === 'string'
          ? params.prompt[0].text
          : '';
      const emitUpdates = () => {
        notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: process.env.FAKE_ACP_ECHO_PROMPT === '1' ? inputText : 'Привет, '
            }
          }
        });
        notify('session/update', {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'мир!' } }
        });
        notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: 'read_file',
            kind: 'read',
            status: 'pending',
            rawInput: { path: 'README.md' }
          }
        });
        notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-1',
            status: 'completed',
            rawOutput: { bytes: 42 }
          }
        });
      };

      const runUpdates = () => {
        if (process.env.FAKE_ACP_TERMINAL === '1') {
          let requestId = 900;
          const requestClient = (method, params) =>
            new Promise((resolve) => {
              requestId += 1;
              pendingRequests.set(requestId, resolve);
              process.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  id: requestId,
                  method,
                  params
                })}\n`
              );
            });
          void (async () => {
            const created = await requestClient('terminal/create', {
              sessionId,
              command: 'echo',
              args: ['hi'],
              cwd: process.cwd()
            });
            const terminalId = created?.terminalId;
            await requestClient('terminal/output', { terminalId });
            await requestClient('terminal/wait_for_exit', { terminalId });
            emitUpdates();
            setTimeout(() => finish('end_turn'), 10);
          })();
          return;
        }
        if (process.env.FAKE_ACP_PERMISSION === '1') {
          pendingPermission = () => {
            emitUpdates();
            setTimeout(() => finish('end_turn'), 10);
          };
          process.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: 900,
              method: 'session/request_permission',
              params: {
                sessionId,
                toolCall: { toolCallId: 'call-perm', title: 'write_file' },
                options: [
                  { optionId: 'allow', name: 'Allow' },
                  { optionId: 'deny', name: 'Deny' }
                ]
              }
            })}\n`
          );
          return;
        }
        emitUpdates();
        setTimeout(() => finish('end_turn'), 10);
      };

      if (process.env.FAKE_ACP_HANG_PROMPT === '1') {
        pendingPrompt = { id: message.id, sessionId, emitUpdates, finish };
        emitUpdates();
        return;
      }
      runUpdates();
      return;
    }

    case 'session/cancel': {
      const pending = pendingPrompt;
      pendingPrompt = undefined;
      if (pending !== undefined) {
        pending.emitUpdates();
        pending.finish('cancelled');
      }
      // session/cancel — notification, ответа нет
      return;
    }

    default:
      if (message.id !== undefined) {
        respondError(message.id, -32601, `fake-acp: метод ${method} не поддержан`);
      }
  }
});

process.on('SIGTERM', () => {
  // #039: проверка ветки SIGKILL — процесс может игнорировать мягкую остановку.
  if (process.env.FAKE_ACP_IGNORE_SIGTERM === '1') {
    return;
  }
  process.exit(0);
});
