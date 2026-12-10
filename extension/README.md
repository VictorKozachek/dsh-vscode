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

Архив проверяется по SHA-512 и по `package.json` (`name=@deepseek-ai/dsh`,
версия должна совпасть с pinned `0.2.2-rc.1`); при ошибке staging удаляется,
рабочий рантайм не подменяется.

## Откуда берётся рантайм

Порядок поиска (`extension/src/runtime/discovery.ts`):

1. bundled — `globalStorage/runtime/lib/bin.js` (то, что поставил VSIX);
2. `dsh.executablePath` — явный путь/имя (явный несуществующий путь — ошибка
   без fallback; дефолтное `dsh` ищется в PATH);
3. `dsh` в PATH;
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
