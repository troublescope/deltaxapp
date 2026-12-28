<div align="center">

# Delta App

**A Telegram bot for media downloads, web screenshots, Bing wallpapers, and group name alerts.**

[![Runtime](https://img.shields.io/badge/runtime-tgcloud-111827)](https://tgcloud.ai)
[![Tests](https://img.shields.io/badge/tests-passing-16a34a)](#verification)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

</div>

---

Delta runs on Telegram Serverless. Six of the seven modules from [DeltaUniverse/DeltaxApp](https://github.com/DeltaUniverse/DeltaxApp) are active. Android OTA extraction is disabled by `DUMP_ENABLED` in `src/lib/modules/index.ts`, including `/dump`, `/ota`, `/payload` and guest ZIP links. AI and Cloudflare bindings are excluded.

## Commands

| Command                                          | Use                                                               |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `/start`                                         | Introduction and command menu                                     |
| `/help [module]`                                 | Commands and examples; `/h` is an alias                           |
| `/dl <link>`                                     | Instagram, TikTok, and X media; `/download` is an alias           |
| `/ss <url>`                                      | Screenshot a public page; `/web` is an alias                      |
| `/wallpaper [random\|0-7] [market] [resolution]` | Bing wallpaper; `/bing` is an alias                               |
| `/ping`                                          | Telegram API latency; `/p` is an alias                            |
| `/namedetector on` or `/namedetector off`          | Group admins can enable or disable name alerts                     |
| `/history [user_id]`                             | Reply to a member or give their ID to see up to 10 changes here    |
| `/setprefix <prefix>`                            | Change the prefix; requires a configured owner                    |

In private chats, use **Older** and **Newer** below a wallpaper to browse the last eight days in place. Your market and resolution stay selected. For example, `/wallpaper jp 1080` opens Japan’s daily image at 1920×1080. Bing metadata is cached for five minutes per market and day.

In private chats, sending a supported post link also downloads it. Commands can
use links in replied messages. In groups, use `/command@deltaxapp` or mention the
bot before the command. Standard inline queries and guest messages are supported;
inline mode must be enabled through BotFather. Group greetings say “Welcome,
{name}.” and can be disabled.

## Group name alerts

Name detection starts **off in each group**. For ordinary group messages, make
the bot an admin or disable privacy mode in BotFather. For membership updates,
Telegram requires both admin status and `chat_member` in `allowed_updates`.
tgcloud derives the webhook subscription from the deployed handlers. After a
full deploy, check `npx tgcloud webhook` for `message`, `edited_message` and
`chat_member`.

Telegram sends no dedicated name-change event. After `/namedetector on`, the bot
silently saves each member’s first observed profile. Later messages, edits,
joins and membership updates can reveal a change. One alert shows all changed
fields with the member’s mention and ID. Bots and anonymous senders are ignored.

KV stores the current profile and up to 10 changes per group and user ID.
Anyone in that group can use `/history` by reply or `/history 123456789`.
Dates are UTC, newest first. Turning detection off stops tracking and keeps
past history. Turning it back on establishes fresh profiles silently.

## Development

Edit bot modules under `src/`. `npm run build` compiles strict TypeScript and stages the JavaScript modules in `tgcloud/`. This folder is generated; run the build before direct CLI commands. `npm test` and `npm run deploy` build automatically.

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
project before trying `/dump`. With the dump API configured, these tasks read
the manifest and call Vercel to reconstruct, verify, and upload the image.
There is no local web server. Build the Vercel function with
`npm run build:dump-api` before deploying the `vercel/` directory.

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

The production dump API is `https://deltax-dump.vercel.app/api/dump`. Set
`dumpApiUrl` and `dumpApiSecret` together using the authenticated configuration
task. The shared secret must match Vercel's `DUMP_API_TGCLOUD_SECRET` or
`DUMP_API_SECRET`. Keep it out of source control and terminal history.
`npx tgcloud run tasks/verify_dump '{}'` checks the configured API through the
platform SDK and compares bot identities without sending a chat message.
See [OTA deployment and API details](docs/dump.md).

## Verification

`tasks/verify` checks module loading, command parsing, help, gzip, cache, KV,
the OTA table, and a real Bing request. It sends no Telegram messages. The local
tests mock the SDK and use synthetic OTA archives.

See [migration notes](docs/migration.md) for provenance and practical limits.
