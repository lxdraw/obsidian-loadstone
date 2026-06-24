# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm install` — install deps.
- `npm run dev` — esbuild watch mode; rewrites `main.js` on change. Reload Obsidian (Cmd/Ctrl-R) to pick up changes.
- `npm run build` — runs `tsc -noEmit` (typecheck) then a minified production bundle. **This is the only check the project has** (no tests, no lint config). Run it before declaring work done.
- `npm run typecheck` — typecheck only.

Output is a single `main.js` next to `manifest.json` + `styles.css`. To test in a real vault, copy those three files into `<vault>/.obsidian/plugins/obsidian-loadstone/` and toggle the plugin off/on.

## Architecture

This is an Obsidian community plugin (per-vault install) that syncs vault contents to S3 using **short-lived AWS credentials issued by Cognito** — no long-lived access keys are stored anywhere.

### Auth pipeline (`src/auth.ts`)

Two-stage AWS auth:
1. **Cognito User Pool** — `USER_PASSWORD_AUTH` returns ID/access/refresh tokens. The `NEW_PASSWORD_REQUIRED` challenge is handled inline by `NewPasswordModal` (Cognito's typical state for freshly created users).
2. **Cognito Identity Pool** — `fromCognitoIdentityPool` exchanges the ID token for temporary STS credentials. `getCredentialsProvider` returns a provider the S3 client refreshes on demand.

`ensureValidTokens` refreshes the ID token when within 5 minutes of expiry; if refresh fails, tokens are cleared and the user is prompted to sign in again. The refresh token is persisted to `data.json` (the only credential at rest).

### Sync algorithm (`src/sync.ts`)

**Three-way merge** between three snapshots, each a `Record<path, SyncFileEntry>` keyed by vault-relative path:
- `base` — `settings.lastSyncManifest.files` (state at end of previous successful sync, stored locally).
- `local` — `listLocalFiles()` of the vault now.
- `remote` — `loadRemoteManifest()` reads `.sync-manifest.json` from the S3 prefix.

`computeSyncActions` emits `push` / `pull` / `delete-local` / `delete-remote` / `conflict` based on which sides changed relative to base. `executeSyncActions` runs them in a fixed order (pull → push → delete-local → delete-remote → conflict). Per-action failures are collected into `result.failed`; if any failed, the merged manifest is **not** uploaded so the next sync re-evaluates.

**Deletions are tombstones**, not absence. Entries get `deleted: true` + `deletedAt`. `pruneTombstones` drops them after `TOMBSTONE_TTL_MS` (30d). This is what lets the algorithm distinguish "never existed here" from "deleted intentionally" across devices.

**Conflict strategies**: `keep-both` (default) renames local to `<name>.conflict-<ISO-timestamp>.<ext>`, uploads both, pulls remote over the original path. `local-wins` / `remote-wins` pick a side.

Content identity is `sha256Hex(fileBytes)`. `listLocalFiles` reuses the previous manifest's hash when `(mtime, size)` match — large unchanged files don't get re-hashed every sync.

### S3 transport (`src/s3client.ts`)

All AWS HTTP traffic goes through Obsidian's `requestUrl` API via the custom `ObsidianHttpHandler` (a Smithy `HttpHandler`). This is **load-bearing** — direct `fetch` would fail CORS on mobile (Capacitor) and desktop alike. Any new AWS SDK client must be built with `requestHandler: getSharedHandler()` (see `createS3Client` / `createCognitoIdpClient`). The handler is shared/cached.

The handler strips `host` and `content-length` headers (the platform sets them) and converts the SDK's body types (`string`/`ArrayBuffer`/`ArrayBufferView`) into what `requestUrl` accepts. Blob bodies are not supported.

### Plugin lifecycle (`src/main.ts`)

- `onload` loads settings, ensures a `vaultId` exists (auto-generated UUID, also seeds the default `vaults/<id>/` prefix), wires the ribbon icon, three commands (`sync-now`, `sign-in`, `force-full-sync`), the settings tab, the status bar, and triggers.
- `reconfigureTriggers` is called whenever the trigger setting changes — it tears down any debounced/periodic timers and re-binds based on `syncTrigger` (`manual` | `on-change` | `periodic`). On-change subscribes to vault `modify`/`create`/`delete`/`rename` events and debounces by `debounceDelayMs`.
- `triggerSync` is the single entry point — it guards against concurrent runs (`syncInProgress`), bails if config is missing, ensures tokens, builds an S3 client, runs the sync cycle, persists the merged manifest on success only, and updates the status bar.

### Settings (`src/settings.ts`)

Settings are persisted via Obsidian's `loadData`/`saveData` (writes to `data.json` in the plugin folder). `vaultId` is generated on first load and never changed. The S3 prefix should be the **same** across devices syncing the same vault, **unique** across different vaults sharing one bucket.

### File listing & exclusion (`src/fileutils.ts`)

`listRecursive` walks `app.vault.adapter` (not `app.vault.getFiles()`) so it sees dotfiles like `.obsidian/...`. `node_modules` and `.git` are hard-skipped during traversal. The manifest key (`.sync-manifest.json`) is always excluded from sync. `matchesAnyPattern` implements a minimal glob (`*`, `**`, `?`) — not a full minimatch.

## Build details

esbuild (`esbuild.config.mjs`) bundles `src/main.ts` to a single CJS `main.js`. `obsidian`, electron, CodeMirror packages, and Node builtins are `external` (provided by Obsidian at runtime). Targets `es2020`, `platform: browser`. AWS SDK pulls in a lot — bundle size is ~400KB.

`tsconfig.json` uses `module: ESNext` + `moduleResolution: Bundler`; do not emit (`tsc -noEmit` only). `strictNullChecks` is on; `noImplicitAny` is on.
