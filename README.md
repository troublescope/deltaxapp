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

| Command                                          | Use                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `/start`                                         | Introduction and command menu                                    |
| `/help [module]`                                 | Commands and examples; `/h` is an alias                          |
| `/dl <link>`                                     | Instagram, TikTok, and X media; `/download` is an alias          |
| `/ss <url>`                                      | Screenshot a public page; `/web` is an alias                     |
| `/wallpaper [random\|0-7] [market] [resolution]` | Bing wallpaper; `/bing` is an alias                              |
| `/ping`                                          | Telegram API latency; `/p` is an alias                           |
| `/namedetector on` or `/namedetector off`        | Legacy alias for name notification controls                      |
| `/alert names on` or `/alert names off`          | Group admins control name notifications; history always stays on |
| `/history [user_id]`                             | Reply to a member or give their ID to see up to 10 changes here  |
| `/setprefix <prefix>`                            | Change the prefix; requires a configured owner                   |

In private chats, use **Older** and **Newer** below a wallpaper to browse the last eight days in place. Your market and resolution stay selected. For example, `/wallpaper jp 1080` opens Japan’s daily image at 1920×1080. Bing metadata is cached for five minutes per market and day.

In private chats, sending a supported post link also downloads it. Commands can
use links in replied messages. In groups, use `/command@deltaxapp` or mention the
bot before the command. Standard inline queries and guest messages are supported;
inline mode must be enabled through BotFather. Group greetings say “Welcome,
{name}.” and can be disabled.

## Alert module

Name and username history is **global per user**, recorded from profiles the bot
observes in groups and private chats. The same history is available across groups. Notifications start **off in each group**. Group admins can use
`/alert names on` or `/alert names off` to control notifications;
`/namedetector on|off` remains an alias. Use `/help alert` for all Alert commands.

For ordinary group messages, make the bot an admin or disable privacy mode in
BotFather. For membership updates, Telegram requires both admin status and
`chat_member` in `allowed_updates`. tgcloud derives the webhook subscription from
the deployed handlers. After a full deploy, check `npx tgcloud webhook` for
`message`, `edited_message` and `chat_member`.

Telegram sends no dedicated name-change event. The first observed profile is a
silent baseline. Later messages, edits, joins and membership updates can reveal
changes. Bots and anonymous senders are ignored. When notifications are enabled,
one alert shows all changed fields with the member’s mention and ID.

KV stores the current profile and the latest 10 changes per user ID globally.
Use `/history` by reply or `/history 123456789`.
History lookups also request the current profile from Telegram and record any
new change. If Telegram refuses that lookup, saved history remains available.
The first profile is a baseline; names from before tracking cannot be recovered.
In a private chat, bare `/history` shows your own history. Dates are UTC, newest first. History continues while notifications are off and
survives failed notification delivery. Enabling notifications does not replay
past changes or reset profiles. Existing history is merged globally while group notification preferences are kept.

## Development

Edit bot modules under `src/`. `npm run build` compiles strict TypeScript and stages the JavaScript modules in `tgcloud/`. This folder is generated; run the build before direct CLI commands. `npm test` and `npm run deploy` build automatically.

## Landing page

The public landing page lives in `landing/` and links to `@deltaxapp`. It uses
plain HTML and CSS with no browser dependencies. Edit those files for content
or styling changes. `npm run build:landing` copies the site to `landing-dist/`;
the full build includes this step. `tgcloud.jsonc` serves that directory as
the static site on the next `npm run deploy`. The CLI prints the live URL.
For a local preview, run `python3 -m http.server 8080 --directory landing`.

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
