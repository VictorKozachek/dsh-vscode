# `extension/src/runtime` — настоящий DSH-рантайм (#021)

`AcpRuntime` запускает `dsh --profile acp` (automation-only ACP stdio) и
реализует порт `DshBridgePort` (#004/#007): `start/stop/request/on`.
Маршрут и риски — `docs/adr/0001-dsh-runtime.md`.

| Файл | Что делает |
|---|---|
| `discovery.ts` | поиск бинаря: настройка → PATH → профиль → npx; инструкция «не найден»; `redactSecrets` |
| `acpPeer.ts` | NDJSON JSON-RPC клиент (корреляция id, таймауты, уведомления) |
| `acpProtocol.ts` | маппинг нашего API ↔ ACP (`session.list/create/resume`, `turn.start/cancel`, `session/update`) |
| `acpRuntime.ts` | супервизор: spawn, `initialize`, версии, backoff-рестарт, SIGTERM→SIGKILL, диагностика |

## Таймаут initialize (#039)

Холодный старт DSH на большом `DSH_HOME` (сессии/память/кэш) и несколько окон
VS Code, стартующих одновременно, могут занимать десятки секунд. Поэтому
`initialize` больше не ограничен жёсткими 30 с:

- `initializeTimeoutMs` (настройка `dsh.runtime.initializeTimeoutMs`, дефолт
  90 000 мс) — отдельный таймаут handshake; обычные запросы остаются на
  `requestTimeoutMs` (30 с);
- `onProgress` отдаёт фазы `discovery/spawn/initialize/retry/ready` и
  прошедшее время ожидания — статус-бар показывает «запуск DSH-рантайма… N с»;
- после таймаута — **один** автоматический повтор: процесс гасится
  SIGTERM→SIGKILL (дерево процессов), затем spawn заново (`initializeRetries`);
- в `diagnostics` и тексте ошибки попадают `cwd`, `PATH`, команда запуска,
  таймаут и последние строки stderr; extension host при этом остаётся жив
  (состояние `failed`).

## Использование

```ts
const runtime = new AcpRuntime({
  workspacePath,
  executablePath: configuration.get('executablePath'),
  profile: configuration.get('profile') ?? 'acp',
  homeDirectory: os.homedir(),
  initializeTimeoutMs: 90_000,
  logger: (line) => output.appendLine(line),
  onProgress: (progress) => statusBar.text = progress.message
});
await runtime.start();                       // failed + instructions, если не найден/не ответил
const sessions = await runtime.request('session.list', { workspaceId });
const { sessionId } = await runtime.request('session.create', { workspaceId });
await runtime.request('turn.start', { sessionId, input });
runtime.on('token', (payload) => …);
await runtime.stop();                        // процессов не остаётся
```

- `diagnostics`: состояние (`starting/running/restarting/failed`), сообщение,
  инструкция установки, путь, версии (`dsh 0.2.2-rc.1`, ACP `0.0.1`), `cwd`,
  `envPath`, `commandLine`, `initializeTimeoutMs`, `stderrTail`.
- `request` отклоняется, пока рантайм не `running`; «не найден» не бросается из
  `start()`, чтобы extension host оставался жив.
- Логи проходят `redactSecrets`: `?token=…`, `Bearer …`, userinfo из URL не
  попадают в вывод.

## Тесты

`tests/runtime-discovery.test.mjs` (порядок поиска, инструкция, редактирование),
`tests/acp-protocol.test.mjs` (маппинг методов/событий),
`tests/acp-runtime.test.mjs` (фейковый ACP-процесс: сессии, ход, отмена,
рестарт, отсутствие бинаря, остановка), `tests/dsh-runtime-e2e.test.mjs`
(опционально — реальный `dsh`, если задан `DSH_E2E_DSH_BIN`).
