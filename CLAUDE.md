# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Что это

YouTube VOT для LG webOS: YouTube для телевизора без рекламы с закадровым переводом Яндекса (Voice Over
Translation). Это форк Павла `PavelDemyanov/youtube-webos-vot` (remote `origin`) от `DjVreditel/youtube-webos-vot`
(remote `upstream`), а тот построен на foxi69/youtube-webos. Пользовательское описание — `README.md`, сборка, патчер
и таблица настроек — `vot-mod/README.md`, что проверено на телевизоре Павла — `vot-mod/LG-G5-VALIDATION.md`.

## Главное правило: свой код только в `vot-mod/`

- `src/` — апстрим-юзерскрипт foxi69. Патчер `vot-mod/patch.cjs` копирует `vot-mod/src/*` в `src/` (`src/vot/`,
  `src/abort-controller-polyfill.ts`) и патчит апстримные файлы (`src/userScript.js`, `src/config.js`, `src/ui.js`,
  `src/ui.css`, `src/launch.js`, `assets/appinfo.json` и др.). Копии в `src/vot/` — генерируемые, их не править:
  изменения теряются при следующем запуске патчера. Сами копии скрыты локальным `.git/info/exclude`, не
  `.gitignore`.
- Патчи идемпотентны (маркер `// @vot-mod`). `WARNING: ... anchor not found` значит, что апстрим поменял файл и
  надо поправить якорь в `patch.cjs`.
- `README.md` и `CHANGELOG.md` в корне перезаписываются из `vot-mod/project/` — править там.
- Новые настройки добавляются в таблицу в `patch.cjs` (она попадает в `src/config.js`); для изолированной проверки
  типов есть заглушка `vot-mod/src/config.d.ts`.

## Команды

Node ≥ 22 (у Павла 25). Из корня:

```bash
npm ci
node vot-mod/patch.cjs --patch-only          # скопировать мод в src/ — перед любой сборкой и bench-проверкой
npm run build                                # легаси-сборка (webOS 3+) → dist/webOSUserScripts/userScript.js
node vot-mod/patch.cjs                       # патч + npm ci + build + ipk в dist/ (youtube.leanback.v4_<ver+100>_all.ipk)
npm run typecheck --prefix vot-mod           # tsc по vot-mod/src (корневой `npm run type-check` сломан: нет tsconfig.base.json)
node --test vot-mod/tests/*.test.mjs         # тесты мода; `node --test vot-mod/tests/` в Node 25 не работает
node --test --test-timeout=20000 vot-mod/tests/ui-navigation.test.mjs
node --test --test-name-pattern="bar button" vot-mod/tests/ui-navigation.test.mjs
```

Проверки собранного бандла (после `--patch-only` и `npm run build`):

```bash
node bench/vot-player-controls-check.cjs     # эти две гоняет и CI (.github/workflows/main.yml)
node bench/vot-oled-preview-check.cjs
node bench/vot-controls-layout-check.cjs     # раскладка кнопок в Chrome (или CHROME_BIN), только локально
```

- Тесты мода транспилируют `.ts` через `typescript` и гоняют их в jsdom или `vm` с моками соседних модулей.
  Переменные `VOT_UI_SOURCE`, `VOT_TRANSLATION_SOURCE`, `VOT_LAYOUT_SOURCE` подставляют другую версию исходника,
  например чтобы показать, что тест падает на старом коде.
- Упавший тест, который не дошёл до `dispose()`, оставляет `setInterval` из `installTranslationButton`, и
  `node --test` висит. Поэтому `--test-timeout` и `try/finally` в тестах.
- `npm test` (= `bench/ci.sh`) — апстримный набор: собирает legacy, modern и perf и прогоняет bench-тесты. На
  macOS с bash 3.2 он падает на пустом массиве под `set -u`. Он оставляет в `dist/` perf-сборку: перед упаковкой
  или выкладкой на телевизор снова `npm run build`.
- Варианты webpack: `--env modern` (новые webOS), `--env perf` (perf_mon), `--env coverage`.

## Архитектура мода (`vot-mod/src/vot/`)

- `index.ts` — `initVot()`, вызывается из пропатченного `src/userScript.js`. При каждом запуске и смене профиля
  аккаунта сбрасывает `enableVot` в `false`.
- `player.ts` — `PlayerManager` над `.html5-video-player`: события `newVideo`/`noVideo` только при смене id видео.
- `translation.ts` — движок: запрос к Яндексу (`client.ts`), кэш ссылок по `videoId_from_to_lively`, загрузка аудио
  кусками, `AudioContext`, синхронизация с событиями `<video>`, громкость оригинала (`original-volume.ts`). Статусы
  уходят в UI через `setStatusCallback`. Если YouTube перезагрузил медиа того же видео (`emptied` без нового id),
  перевод возобновляется сам, не больше трёх раз за минуту.
- `sabr.ts`, `sabr-core.js` — аудио ещё не переведённых видео: перехват SABR-запросов плеера и выгрузка на перевод.
- `ui.ts` — верхняя панель (кнопка перевода, голос, CC, меню, крестик) и меню настроек; владеет фокусом, пультом,
  курсором Magic Remote и колесом, пока курсор над ней.
- `progress-core.js`, `progress-badge.ts` — индикатор подготовки перевода в правом верхнем углу. Свой процент есть
  только у скачивания аудио, поэтому `progress-core.js` сводит все этапы (их тексты приходят из `setStatus`) к одному
  растущему числу; 100% — только при `playing`. Новый этап или текст статуса добавлять и туда. Времена в
  `progress-badge.ts` связаны с `transition` в `vot.css`.
- `controls-button.ts` — две кнопки в нативных контролах плеера перед шестерёнкой: «Я» (меню перевода) и
  переключатель перевода. Инкрементальный DOM YouTube выкидывает чужие узлы при перерисовке, поэтому кнопки
  возвращаются через `MutationObserver` в той же микрозадаче.
- Смысл переключателя: он горит, пока перевод этого видео идёт или запускается (`isBusy() || startPending`), а
  `enableVot` значит «переводить новые видео». Переключатель, строка «Перевод» и главная кнопка панели вызывают
  один и тот же `toggleTranslationOnOff`.
- `subtitles.ts`, `subtitle-core.js` — субтитры Яндекса; `sync-core.js` — чистая логика синхронизации звука
  (после правок звукового движка — `sync-core.test.mjs`).

## Три варианта приложения и Cobalt

- `youtube.leanback.v4` (`_all.ipk`) — на встроенном браузере webOS, ID оригинального YouTube.
- `youtube.leanback.v4` (`_arm.ipk`) и отдельный `youtube.vot.cobalt` — на движке Cobalt. Сборка в `cobalt-port/`:
  RF1705/youtube-webos-cobalt-adfree + youtube/cobalt в Docker, патчи `cobalt-port/patches/`. Юзерскрипт там
  работает как `content/web/adblock/adblockPreload.js` = `cobalt-port/inject/prefix.js` + `userScript.js` +
  `suffix.js` (см. `cobalt-port/package.sh`).
- Особенности Cobalt, на которых уже обжигались:
  - `<img>` в `prefix.js` подменён фоновым блоком и теряет размер внутри flex-кнопки — иконки рисовать фоном
    элемента.
  - Полифилл `click()` шлёт простой `Event` без `detail`.
  - `mouseenter` может не прийти — наведение проверять на каждом `mousemove`/`mouseover`.
  - Скрытие курсора присылает движение на `body`.
  - OK Magic Remote под курсором приходит как Enter элементу в фокусе, а YouTube держит фокус на play/pause.
    Своя кнопка под курсором должна забрать фокус и поглотить нажатие, иначе видео встанет на паузу.
- LG G5 (webOS 11): громкость оригинала меняется, только если в команде Starfish есть `"ease":{...,"type":"Linear"}`
  (патч `0002`). Без пересборки в Docker то же самое делает `cobalt-port/patch-binary-volume-ease.py`, но только
  для бинарника 101.5.2 (проверяет sha256).

## Телевизор Павла

LG OLED77G5RLA, webOS 11.2, режим разработчика: устройство `lg-g5` в `~/.webos/tv/novacom-devices.json`,
пользователь `prisoner`, порт 9922, ключ с паролем. Установлен отдельный `youtube.vot.cobalt` 101.5.2 с
пропатченным бинарником `cobalt`.

- Выкладка — только заменой `adblockPreload.js` в
  `/media/developer/apps/usr/palm/applications/youtube.vot.cobalt/content/web/adblock/`. Сначала `npm run build`
  (не perf), склеить prefix + бандл + suffix, залить по SFTP как `.new`, `chmod 644`, `mv -f` поверх, затем
  `npx ares-launch -d lg-g5 --close youtube.vot.cobalt` и `npx ares-launch -d lg-g5 youtube.vot.cobalt`.
- `ares-push`, `ares-pull`, `ares-log` в профиле tv не работают. `vot-mod/tools/tv.cjs` не умеет ключ с паролем:
  SFTP — через `ssh2` из `node_modules/@webos-tools/cli` с данными устройства из того же JSON.
  `npm run deploy` ставит `ares-install`'ом браузерную `youtube.leanback.v4_*_all.ipk` на устройство по умолчанию,
  а не обновляет `youtube.vot.cobalt`.
- Не переустанавливать IPK без согласия Павла: вход в YouTube и Яндекс лежит в папке приложения
  (`.starboard.<base64 url>.storage`) и сотрётся. После переустановки заново накатить бинарный патч громкости.
- Резервные копии стоковых файлов (preload, `cobalt`, `appinfo.json`, иконки) — в `dist/tv-backup/` (не в git).
- Отладчик на порту 9222 принадлежит системному YouTube, страницу нашего приложения без root не посмотреть.
  `luna-send-pub` к менеджеру приложений — Denied. Лаунчер держит иконки в памяти до полного обесточивания
  телевизора: выключение с пульта — только сон, проверка — `cat /proc/uptime` по SSH.

## Релизы

Push в `main` запускает `.github/workflows/release-vot.yml`. Если релиза с версией из `vot-mod/package.json` ещё
нет, он собирает ipk, прогоняет тесты и проверку типов, публикует GitHub Release `v<версия>` и сам коммитит
`repo.json` в `main`. Для выпуска поднять `version` в `vot-mod/package.json` и добавить раздел `## <версия>` в
`vot-mod/project/CHANGELOG.md`. Версия приложения = версия мода с мажором +100 (1.5.2 → 101.5.2).

- В форке Actions ни разу не запускались (на 22.12.2026): релиз 1.6.0 выпущен локально теми же шагами, см. «Выпуск
  новой версии» в `vot-mod/README.md`. Сначала проверить `gh run list`, чтобы не выпустить релиз дважды.
- Пакет `youtube.vot.cobalt` workflow не собирает: `cobalt-port/repack-ipk.py` из опубликованного пакета 101.5.2 (копия
  в `dist/tv-ipk-src/`), затем `gh release upload`.
- Ссылки в `repo.json` строятся из `GITHUB_REPO` в `patch.cjs` — там форк Павла, при слиянии с upstream не потерять.
