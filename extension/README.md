# DSH for VS Code

Расширение работает с DSH-рантаймом через ACP (stdio JSON-RPC) и не требует
отдельного приложения DSH: достаточно VS Code и установленного VSIX.

## Установка «только VSIX»

1. Установите `.vsix` через `code --install-extension dsh-vscode-*.vsix` или
   панель Extensions → `…` → Install from VSIX.
2. В настройках задайте источник pinned-рантайма:
   - `dsh.runtime.downloadUrl` — URL архива рантайма (npm-pack tarball
     `@deepseek-ai/dsh` или архив с корнем рантайма, включая зависимости);
   - `dsh.runtime.checksum` — SHA-512 в формате npm integrity (`sha512-…`).
3. Выполните `DSH: Install Runtime`. Расширение покажет версию, запросит
   согласие и скачает архив **только** в `globalStorageUri` расширения
   (`…/globalStorage/<publisher>.<extension>/runtime`). Системные каталоги,
   `~/.dsh` и глобальный npm не используются.
4. Перезагрузите окно по предложению после установки (или выполните
   `Developer: Reload Window`).

Архив скачивается потоково в staging с инкрементальным SHA-512 (таймаут —
на простой, а не на весь файл), проверяется по checksum и `package.json`
(`name=@deepseek-ai/dsh`, версия должна совпасть с pinned `0.2.2-rc.1`).
Подмена атомарна: старый рантайм уходит в backup, удаляется только после
успешного `rename`; при ошибке staging удаляется, рабочий рантайм остаётся.

## Откуда берётся рантайм

Порядок поиска (`extension/src/runtime/discovery.ts`):

1. **явный** `dsh.executablePath` (не дефолтный `dsh`) — договор пользователя:
   закрепляет путь/версию и не проигрывает bundled;
2. bundled — `globalStorage/runtime/lib/bin.js` (то, что поставил VSIX);
3. `dsh.executablePath = "dsh"` (дефолт) / `dsh` в PATH — явный несуществующий
   пользовательский путь по-прежнему ошибка без fallback;
4. профиль `~/.dsh/profiles/<profile>/node_modules/.bin/dsh`;
5. `npx @deepseek-ai/dsh@0.2.2-rc.1` — последний резерв.

`Output → DSH` пишет кандидатов, причины отказа, выбранный источник и версию
(`dsh --version`). Несовместимая версия в `dsh.executablePath` даёт понятную
ошибку с действием «Указать путь»; bundled-рантайм другой версии пропускается.

## Офлайн и ошибки

Если рантайм не найден/не скачался, расширение не падает: панель показывает
сохранённые сессии воркспейса из `~/.dsh/sessions` (#025) в read-only режиме,
а `DSH: Install Runtime` можно повторить. Ошибки скачивания попадают в
`Output → DSH`; действия — «Указать путь» / «Открыть лог».

## Обновление

Рантайм обновляется отдельно от VSIX: новый `downloadUrl`/`checksum` +
`DSH: Install Runtime` (существующий рантайм другой версии заменяется), либо
пользователь закрепляет свой путь в `dsh.executablePath`. Версия видна в
`Output → DSH` и в статусе после запуска.
