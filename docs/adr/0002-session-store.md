# ADR 0002: исторические сессии — read-only хранилище DSH

## Контекст

Панель Sessions видела только сессии собственного ACP-процесса расширения.
Сессии приложения DSH лежат в общем хранилище
`~/.dsh/sessions/<encoded-cwd>/session-<uuid>/session.v4.jsonl.zstd`
(несколько zstd-кадров, по кадру на JSONL-строку) и в `session/list`
ACP-рантайма не попадают.

## Спайк ACP (0.2.2-rc.1)

- ACP-спецификация определяет `session/list` и `session/load`
  (https://agentclientprotocol.com/protocol/v1/session-list.md): список
  поддерживается при `sessionCapabilities.list`, `session/load` должен
  проигрывать историю.
- Для `dsh-acp-app` 0.2.2-rc.1 известно ограничение: `session/load`
  отсутствует, а `session/resume` не воспроизводит историю
  (обсуждение deepseek-harness #6324); сообщество делает внешние
  bridge-плагины для replay.
- В окружении ACP-процесс не удалось поднять для E2E (sandbox запрещает
  запись в `~/.dsh/profiles/acp`), поэтому поведение зафиксировано по
  спецификации и известному ограничению.

## Решение

1. **Список**: read-only чтение `~/.dsh/sessions/<encoded-cwd>/` —
   `SessionStore` разбирает заголовки (id, title/first user message, preset,
   createdAt/updatedAt) и кэширует по mtime/size. zstd-кадры разделяются
   вручную (`splitZstdFrames`), потому что Node zstd API читает только первый
   кадр.
2. **Слияние**: `mergeSessionSources` объединяет ACP-сессии и исторические без
   дублей по id (нормализация `session-`), активная помечается `active`,
   ACP-метаданные приоритетнее.
3. **Открытие**: `session/load` не используется (нет в dsh-acp-app 0.2.2-rc.1).
   Клик по исторической сессии открывает read-only историю из v4-логов через
   virtual document `dsh-session-history`; продолжение в ACP недоступно —
   можно создать новую сессию (отдельный UX-шаг).
4. **Безопасность**: хранилище только читается (`readdir`/`stat`/`readFile`),
   без записи и миграций; битые/чужие логи попадают в warnings, панель не
   падает.

## Последствия

- История доступна офлайн и не зависит от ACP.
- Продолжение исторической сессии появится, когда `dsh-acp-app` добавит
  `session/load` (или будет согласован replay-механизм).
