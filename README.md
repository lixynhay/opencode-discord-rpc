# opencode-discord-rpc

Discord Rich Presence для OpenCode: в профиле Discord появляется статус «играет в…»
с текущим проектом, агентом, моделью и запущенным инструментом.

Плагин сам говорит с локальным Discord по его IPC-сокету
(`discord-ipc-0` … `discord-ipc-9`, на Windows — именованный канал
`\\.\pipe\discord-ipc-N`). Зависимостей нет: `npm install` не нужен.

## Что показывает

Простой (модель выключена, ничего не выполняется):

```
OpenCode
Idle
in Downloads · deepseek-v4.1-flash-free
```

Работа (модель думает, вызван инструмент):

```
OpenCode
Working on Downloads
build · deepseek-v4.1-flash-free · → shell
00:42 elapsed
```

Строку «OpenCode» сверху задаёт приложение Discord, а не плагин: она равна
названию твоего Discord Application, поэтому переименовать её можно только на
портале разработчика.

## Установка

Плагин — это одна папка с `index.ts`, зависимостей нет и `npm install` не нужен.
Ставится любым из трёх способов.

### 1. Поставить плагин

**Через CLI (глобально, обновляется командой):**

```sh
opencode plugin add github:lixynhay/opencode-discord-rpc
```

Без `#main` и без версии установится текущий коммит и останется на нём —
обновление вручную: `opencode plugin update opencode-discord-rpc`. Чтобы
обновления подтягивались сами при старте, ставь с веткой:

```sh
opencode plugin add github:lixynhay/opencode-discord-rpc#main
```

**Клон в глобальную папку плагинов** — OpenCode подхватывает всё из
`~/.config/opencode/plugins/` без записи в конфиг:

```sh
git clone https://github.com/lixynhay/opencode-discord-rpc ~/.config/opencode/plugins/discord-rpc
```

На Windows то же самое кладёт папку в `%USERPROFILE%\.config\opencode\plugins\discord-rpc`.

**Только для одного проекта** — в `.opencode/plugins/` внутри проекта:

```sh
git clone https://github.com/lixynhay/opencode-discord-rpc .opencode/plugins/discord-rpc
```

После установки проверь, что плагин загрузился: `/discord-rpc status`.
Если нет — `/reload`, а если и после него нет, `opencode service restart`.

### 2. Дать ему Discord Application ID

Rich Presence в Discord не работает без приложения, которое её отображает:

1. Открой https://discord.com/developers/applications → **New Application**.
2. Назови его `OpenCode` (это имя увидят другие).
3. Скопируй **Application ID** со страницы General Information.
4. Вставь его в `~/.config/opencode/discord-rpc.json`:

```json
{
  "clientId": "123456789012345678"
}
```

5. Примени конфиг без перезапуска приложения: выполни в OpenCode `/reload`.

Discord desktop должен быть запущен. Если он закрыт, плагин молча ждёт и
подключается сам, как только Discord появится (без спама в лог).

В логе сервера (`~/.local/share/opencode/log/opencode.log`) должны появиться:

```
[discord-rpc] connected to Discord over \\?\pipe\discord-ipc-0
[discord-rpc] Rich Presence is live
```

### Где ещё можно задать clientId

Порядок приоритета (первое найденное побеждает):

1. опции плагина в `opencode.json(c)` — если указываешь плагин путём:

   ```jsonc
   {
     "plugins": [
       { "package": "./plugins/discord-rpc", "options": { "clientId": "123456789012345678" } }
     ]
   }
   ```

2. `~/.config/opencode/discord-rpc.json`;
3. переменная окружения `OPENCODE_DISCORD_CLIENT_ID` (или `DISCORD_RPC_CLIENT_ID`).

Плагин из `plugins/` подхватывается без записи в конфиг — тогда работает
вариант 2 или 3.

## Команда

```
/discord-rpc            # переключить on/off
/discord-rpc on|off     # включить/выключить явно
/discord-rpc status     # показать состояние и связь с Discord
```

Состояние переключения живёт до перезагрузки плагина; чтобы выключить навсегда,
поставь `"enabled": false` в конфиге.

## Конфиг

Все поля необязательны, значения по умолчанию показаны ниже.

```json
{
  "clientId": "123456789012345678",
  "enabled": true,
  "showProject": true,
  "showSessionTitle": false,
  "showAgent": true,
  "showModel": true,
  "showTool": true,
  "showElapsed": true,
  "idleText": "Idle",
  "workingText": "Working",
  "largeImage": "opencode",
  "largeText": "OpenCode",
  "smallImage": "busy",
  "smallText": "running",
  "buttons": [{ "label": "opencode.ai", "url": "https://opencode.ai" }],
  "minUpdateIntervalMs": 4500,
  "reconnectMaxDelayMs": 60000
}
```

- `showProject` — имя папки проекта в строке состояния.
- `showSessionTitle` — заголовок сессии вместо `Working on <проект>`
  (заголовок генерирует модель, поэтому это ещё и приватность).
- `showAgent`, `showModel`, `showTool` — что попадает во вторую строку.
- `showElapsed` — таймер «elapsed» с начала текущей фазы.
- `largeImage` / `smallImage` — ключи **assets**, загруженных в твоём приложении
  (Rich Presence Assets), иначе Discord просто ничего не покажет.
- `buttons` — до двух кнопок-ссылок.
- `minUpdateIntervalMs` — не чаще одного обновления в этот интервал: у Discord
  лимит 5 обновлений за 20 секунд, поэтому по умолчанию 4.5 с, а бурсты
  схлопываются в последнее состояние.
- `reconnectMaxDelayMs` — потолок экспоненциальной задержки переподключения.

## Приватность

В Discord уходит только то, что видно в примерах выше: имя папки проекта, агент,
ID модели, имя инструмента и (если включено) заголовок сессии. Текст промптов,
содержимое файлов и ответы модели не отправляются никогда — плагин их даже не
читает.

Важно: Rich Presence видна всем, у кого открыт твой профиль. Если имена проектов
чувствительны — поставь `"showProject": false`.

## Ограничения

- Нужен запущенный **Discord desktop**. Веб-версия и Discord из браузера IPC не
  отдают.
- Один Discord Application ID на всех: два сервера OpenCode (TUI и Desktop)
  могут перетягивать статус друг у друга — активность ставит тот, кто обновился
  последним.
- OpenCode **V2** (проверено на 2.4.2). V1-хуки (`server()`) не реализованы.
- Заголовок сессии подтягивается через `ctx.session.get` только при включённом
  `showSessionTitle`, остальные данные приходят из хуков и событий.

## Как это устроено

- `ctx.session.hook("prompt")` — пользователь отправил промпт: статус `working`.
- `ctx.session.hook("context")` — перед вызовом модели приходят `agent` и
  `model`, они попадают во вторую строку.
- `ctx.tool.hook("execute.before"/"execute.after")` — какой инструмент сейчас
  выполняется (`→ shell`, `→ read`, …).
- `ctx.event.subscribe({ types: [...] })` — `session.execution.started` включает
  `working`, `session.execution.succeeded/failed/interrupted` и `session.idle`
  возвращают `Idle`. Счётчик занятых сессий не даёт одной сессии погасить статус
  другой.
- Один сервер OpenCode держит несколько локаций, и `setup()` выполняется для
  каждой, причём **каждая локация загружает свою копию модуля**. Поэтому реестр
  соединений живёт в `globalThis`, а не в области модуля: иначе каждая локация
  открывала бы свой сокет, Discord получал бы 4 соединения с одним Application ID
  и начинал бы молча игнорировать рукопожатия. Сейчас соединение одно, а
  победитель выбирается по правилу «работающая локация важнее, свежая важнее
  старой».

## Грабли, проверенные на практике

- **`socket.setNoDelay(true)` ломает чтение.** Bun принимает вызов на именованном
  канале Windows, но после него события `data` не приходят вообще: `write`
  проходит (49 байт рукопожатия уходят), ответ Discord теряется, и плагин видит
  только таймаут. В коде вызова нет, рядом оставлен комментарий.
- **Discord троттлит рукопожатия по Application ID.** Если открыть много
  соединений подряд, Discord перестаёт отвечать именно этому ID (другие ID в то
  же время отвечают `READY`), причём молча — без `CLOSE`. Помогает пауза
  ~2 минуты без подключений; поэтому ретраи идут с экспоненциальной задержкой и
  джиттером, а не каждые 2 секунды.

## Проверено

- `bun test` — 12 тестов (`test/render.test.ts`, `test/pick.test.ts`): сборка
  payload (проект, агент, модель, инструмент, таймер), скрытие проекта, заголовок
  сессии, обрезка до 128 символов, assets/buttons, выключенный режим, а также
  приоритет локаций в общем хабе.
- Живой транспорт: подключение к `\\?\pipe\discord-ipc-0` (Bun 1.4.5 — тот же
  рантайм, что у OpenCode), рукопожатие, `READY` от Discord.
- Живой статус в Discord: на профиле отображается `Playing OpenCode` с
  `Idle / in <проект>` в простое и `Working on Downloads` +
  `build · deepseek-v4.1-flash-… · → shell` во время работы.
- Загрузка сервером: `setup()` исполняется для каждой локации
  (`opencode api post /api/location/reload`), при этом открывается одно
  соединение на процесс.
