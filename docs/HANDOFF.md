# Cuarenta: handoff

Cuarenta is the Ecuadorian card game, built for **Snapie** as the React Native library
`@mantequilla-soft/cuarenta` (yarn workspaces: the library, `example/`, `server/`). Read this
first, then `src/game/RULES.md` (the rules as implemented) and `server/README.md` (the API).

## Where things stand

- **Rules engine** (`src/game`): pure TypeScript, no rendering. Optional captures, soplo, caída and
  limpia, 38-point rule, match to 40, alternating dealer. Used by both the app and the server.
- **App** (`example/`): Skia + Reanimated renderer (drag to play, tap to preselect, yellow
  highlight, movable table cards, animations). `src/useGame.ts` plays a local game against a
  computer opponent with the human fixed in seat 0. **Verified on iOS and Android.**
- **Server** (`server/`): authoritative game server. Hive posting-key login (same wire protocol as
  Snapie's `/api/chat/auth/*`), games in SQLite, per-viewer snapshots, 48 h turn timer, and the
  lobby (random match, challenge by Hive name, private codes). 320+ tests. **Deployed** at
  `https://menosoft.xyz/cuarenta` (see "Deployment"); dev mode still works locally.
- **Not built:** a client for the server, WebSockets, notifications, ratings.
- `src/CuarentaView` (SpriteKit, iOS only) stays in the library as an escape hatch. The example
  does not use it.

## Decisions already made (don't re-ask)

- Slow, asynchronous games. No reliable push notifications exist yet (Snapie's Firebase effort is
  unfinished), so v1 is "open the app, see games waiting for you". Notifications get a pluggable
  `notify(player, "your turn")` later.
- Identity is the Hive account. No Sign in with Apple. Snapie keeps the posting key on the device.
- Game state stays on our server, not the chain (hidden hands, RC cost). The chain is for login;
  optionally later a seed-hash commit/reveal and results.
- Plain `node:http`, no Express. Routes are a table (`routes.ts`) and a handler gets the verified
  account from the dispatcher, never from the request.
- iOS first, Android verified; **leave Snapie unchanged**. Never handle anyone's private keys.
- Don't commit or push unless asked. Keep the user's email and personal details out of any
  external request.

## Contracts both sides depend on

- **Wire format of a move:** `{ "card": "clubs_7", "take": ["hearts_3"] }` or `{ "soplo": true }`;
  card ids are `<suit>_<rank>`; ranks `A 2-7 J Q K`. The client sends ids only, the server decides.
- **`Snapshot`** (`src/game/view.ts`) is what a client renders; it carries `seq`. Fetch
  `GET /games/:id/updates?after=<last seq>` to get every snapshot you missed, oldest first, and
  animate through them.
- **Lobby routes** are specified in `server/README.md` ("Lobby"). A matched game arrives as a
  `GameView`; the waiting player of a random match learns of it by polling `/lobby` and `/games`.
- **Login:** `POST /auth/challenge`, sign `sha256(challenge)` with the posting key (Keychain
  `requestSignBuffer` format), `POST /auth/verify` for a 1 h token; re-sign silently when it is
  within a minute of expiry, there is no refresh token.

## Running it

```
yarn install                      # root (yarn 4 via corepack; Node 24)
cd server && yarn dev             # local server, DEV MODE: any account name logs in
cd example && yarn start          # Metro;  yarn ios / yarn android in another shell
yarn test                         # all tests, from the root
```

On the maintainer's Mac, Xcode lives at `~/Downloads/Xcode.app` (`export
DEVELOPER_DIR=~/Downloads/Xcode.app/Contents/Developer`) and yarn is
`node .yarn/releases/yarn-4.11.0.cjs`. In dev mode the app can log in as any name: sign the
challenge with `devPrivateKey(name)` from `server/src/dev.ts` (sha256 of `cuarenta-dev-key:<name>`).
Do not ship that key into a release build.

## Deployment

Live since 2026-12-23 on a shared server that also runs other services, so touch only Cuarenta's
own pieces.

| What     | Where                                                                                  |
| -------- | -------------------------------------------------------------------------------------- |
| URL      | `https://menosoft.xyz/cuarenta` (`/health` answers `{"ok":true}`)                      |
| Code     | `/srv/code/cuarenta` (`server/` and `src/game/`; a copy, not a git checkout)           |
| Process  | PM2 app `cuarenta`, under the same user as the other apps (`server/ecosystem.config.js`) |
| Node     | 24.24.0 from nvm, used by Cuarenta only; the nvm default stays 20                      |
| Port     | `127.0.0.1:3040`                                                                       |
| nginx    | `location /cuarenta/` in `/etc/nginx/sites-available/menosoft.xyz`                     |
| Settings | `/srv/code/cuarenta/server/.env` (mode 600, holds the token secret; never commit it)   |
| Database | `/srv/code/cuarenta/data/cuarenta.db` (SQLite, WAL mode)                               |
| Logs     | `pm2 logs cuarenta`; backups log to `data/backup.log`                                  |

`.env` sets `CUARENTA_JWT_SECRET`, `CUARENTA_PORT=3040`, `CUARENTA_DB`, `CUARENTA_TRUST_PROXY=1`
and `NODE_ENV=production`. Dev mode is off.

**Update:** commit, then run `server/deploy.sh` on the server. It deploys committed code only,
installs dependencies when `server/package.json` changed, restarts `cuarenta` and checks `/health`.
Files deleted from the repo must be removed from `/srv/code/cuarenta` by hand. The npm lockfile
exists only on the server.

**nginx:** keep `proxy_set_header X-Forwarded-For $remote_addr;` in the Cuarenta block. The server
trusts the first address in that header, so `$proxy_add_x_forwarded_for` would let a client get
around the login rate limit. Keep the trailing slash in `proxy_pass http://127.0.0.1:3040/;`, and
run `sudo nginx -t` before reloading: the file also serves other apps.

**Backups:** the user's crontab runs `server/tools/backup.ts` at 03:15 UTC and keeps 14 copies in
`data/backups/`. They are on the same machine as the database. To restore (not yet tried):

```
cd /srv/code/cuarenta/data
pm2 stop cuarenta
rm -f cuarenta.db-wal cuarenta.db-shm
cp backups/cuarenta-YYYY-MM-DD.db cuarenta.db
pm2 start cuarenta
```

## Track 1: client for networked play (frontend session)

Goal: play a real game against another account from the example app.

1. **`GameSource` abstraction.** Today `useGame` owns a local `Session` and assumes seat 0. Split
   it so the renderer is fed by either a local source (the computer opponent, as now) or a remote
   one, with the same outputs: the current `Snapshot`, the played-card events to animate, round and
   match results. Keep `useGame` working for local play.
2. **`useRemoteGame(gameId)`.** Load `GET /games/:id`, send moves with `POST /games/:id/actions`,
   and catch up with `/updates?after=seq`, feeding snapshots to the existing choreography so a move
   made while you were away plays out. Handle `409 not_your_turn`, `422 illegal_move` and a
   finished game (`status: finished`, `winner`, `endReason`). Poll while the game screen is open
   (every few seconds; slower in the background).
3. **Login client.** Challenge, sign, verify, cache the token, re-sign near expiry. In the example
   use dev keys against localhost; in Snapie the signer is Keychain/posting key (don't build that
   part: expose a `sign(challenge) => signature` callback).
4. **Screens:** a lobby ("find a match", "challenge a friend", "create / join a code") and "your
   games" (your turn first). The server returns the ordering in `GET /games`.
5. Tests for the pure parts (catch-up ordering, token expiry), as with `touchLogic`.

Don't change `src/game` rules without telling the server owner: both run the same engine and a
mismatch breaks replay.

## Track 2: server operations and the next server features (server session)

1. ~~Deploy~~ **Done**, see "Deployment". Still open: off-machine backups and a trial restore.
2. **Test a real Hive login** (not done yet) with a real posting key, which the maintainer supplies
   through `--key-env` on their own machine, from `server/`:
   `yarn client token <name> --url https://menosoft.xyz/cuarenta --key-env HIVE_KEY`.
   Never ask for or handle a key.
3. **Live updates:** WebSockets (`ws`) so a player sees the opponent's move and matches at once.
4. **Notifications:** a `notify(player, event)` interface, no-op first.
5. Later: ratings, optional Hive anchoring (seed-hash commit/reveal, results), moving login
   challenges into the store before running more than one instance, a limit so two players can't be
   matched repeatedly by random seeks.

Known gaps: Snapie's own server code isn't available, so its real token lifetime and challenge
handling are unverified; there is no check that a challenged account exists on Hive.
