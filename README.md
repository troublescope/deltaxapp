# Delta for Telegram Serverless

Seven modules from DeltaUniverse/DeltaxApp, adapted for tgcloud: downloader, OTA dump,
web screenshots, Bing wallpaper, ping, start, and help. AI and Cloudflare bindings
are excluded. The platform handles the bot token, webhook, and execution.

## Commands

| Command                                          | Use                                                               |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `/start`                                         | Introduction and command menu                                     |
| `/help [module]`                                 | Commands and examples; `/h` is an alias                           |
| `/dl <link>`                                     | Instagram, TikTok, and X media; `/download` is an alias           |
| `/ss <url>`                                      | Screenshot a public page; `/web` is an alias                      |
| `/wallpaper [random\|0-7] [market] [resolution]` | Bing wallpaper; `/bing` is an alias                               |
| `/ping`                                          | Telegram API latency; `/p` is an alias                            |
| `/dump [partitions...] <ota.zip URL>`            | List or extract OTA partitions; `/ota` and `/payload` are aliases |
| `/setprefix <prefix>`                            | Change the prefix; requires a configured owner                    |

In private chats, sending a supported post link also downloads it. Commands can
use links in replied messages. In groups, use `/command@deltaxapp` or mention the
bot before the command. Standard inline queries and guest messages are supported;
inline mode must be enabled through BotFather. Group greetings say “Welcome,
{name}.” and can be disabled.

## Setup and deployment

```sh
npm ci
npx tgcloud login
npm run check
npm test
npx tgcloud push tgcloud/schema.js
npm run migrate
npm run deploy
npx tgcloud run tasks/verify '{}'
```

`push` deploys code; `migrate` creates the OTA session table. OTA work uses the
`process_message` and `extract_partition` background tasks, so deploy the full
project before trying `/dump`. There is no local web server or build step.

Set the bot owner's Telegram user ID using the authenticated CLI:

```sh
npx tgcloud run tasks/configure '{ ownerId: 123456789 }'
```

This task returns configuration field names, never secrets. To disable join
messages:

```sh
npx tgcloud run tasks/configure '{ greetings: false }'
```

Configuration stays in KV across updates and deployments. The owner is unset by
default; no user can change the prefix until configured.

`tasks/verify` checks module loading, command parsing, help, gzip, cache, KV,
the OTA table, and a real Bing request. It sends no Telegram messages. The local
tests mock the SDK and use synthetic OTA archives.

See [migration notes](docs/migration.md) for provenance and practical limits.
