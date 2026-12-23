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
  lobby (random match, challenge by Hive name, private codes). 320+ tests. Runs locally in dev mode.
- **Not built:** a client for the server, WebSockets, notifications, ratings, deployment.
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

1. **Deploy a staging copy** on the maintainer's spare server (it hosts Snapie's legacy auth).
   Needs from them: OS, Node version (24+; the server uses `node:sqlite`), nginx or Caddy, Docker
   or not. Deliver a systemd unit, an env-file template, a reverse-proxy snippet, a backup job for
   `CUARENTA_DB` and a runbook. Separate user, port, secret and database from the legacy service;
   own hostname with HTTPS; `CUARENTA_TRUST_PROXY=1`; dev mode off.
2. **Test a real Hive login** with a real posting key, which the maintainer supplies through
   `--key-env` on their own machine. Never ask for or handle a key.
3. **Live updates:** WebSockets (`ws`) so a player sees the opponent's move and matches at once.
4. **Notifications:** a `notify(player, event)` interface, no-op first.
5. Later: ratings, optional Hive anchoring (seed-hash commit/reveal, results), moving login
   challenges into the store before running more than one instance, a limit so two players can't be
   matched repeatedly by random seeks.

Known gaps: Snapie's own server code isn't available, so its real token lifetime and challenge
handling are unverified; there is no check that a challenged account exists on Hive.
