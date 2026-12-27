# Cuarenta server

The authoritative game server: it runs the same rules engine as the app (`../src/game`), keeps
games in SQLite, and logs players in with their Hive posting key.

## Login (same wire protocol as Snapie's `/api/chat/auth/*`)

| Call                   | Body                                       | Answer                                 |
| ---------------------- | ------------------------------------------ | -------------------------------------- |
| `POST /auth/challenge` | `{ "username": "alice" }`                  | `{ "challenge", "expiresAt" }`         |
| `POST /auth/verify`    | `{ "username", "challenge", "signature" }` | `{ "token", "username", "expiresAt" }` |
| `GET /me` (Bearer)     |                                            | `{ "username" }`                       |
| `GET /health`          |                                            | `{ "ok": true }`                       |

- `signature` is hex of 65 bytes, `[recovery + 31, r (32), s (32)]`, over `sha256(challenge)`: what
  Hive Keychain's `requestSignBuffer` returns and what Snapie's `pointsAuthService` produces.
- The server recovers the public key from the signature and checks it is a posting key (with enough
  weight) of that account on Hive. Delegated posting authority (`account_auths`) is not honoured.
- A challenge is answerable **once** and lives 5 minutes. The token is an HS256 JWT valid for
  1 hour; there is no refresh token. Clients re-sign silently, like Snapie's do.
- Errors are `{ "error": code }`: `expired` (401) means "sign in again", `unavailable` (503) means
  Hive could not be reached, `rate_limited` (429) applies to the two login calls.

## Games (all need `Authorization: Bearer <token>`)

| Call                             | Does                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /games`                     | The caller's games: theirs to move first, finished last.                                                                                                                  |
| `GET /games/:id`                 | One game, as the caller sees it (their hand, never the opponent's).                                                                                                       |
| `GET /games/:id/updates?after=N` | The snapshots after `seq` N, oldest first, to animate what was missed.                                                                                                    |
| `GET /games/:id/stream`          | Server-sent events: one `data: changed` each time the game changes. Then ask for `updates`.                                                                               |
| `POST /games/:id/actions`        | `{ "card": "clubs_7", "take": ["hearts_3"] }`, `{ "soplo": true }` or `{ "ronda": true }` (announce before the first card of a deal if you hold three or more of a rank). |
| `POST /games/:id/resign`         | Concede.                                                                                                                                                                  |

- Routes are authenticated unless declared `publicRoute`. The dispatcher (`router.ts`) checks the
  token and hands the handler the account; the account is never read from a body or a URL.
- A game you are not in answers exactly like one that does not exist (404).
- Errors: 409 not your turn / game over, 422 illegal move, 400 malformed request.
- Games are created only through the lobby (below).

## Lobby: how games get started (the contract for clients)

All lobby calls need a token. Every successful call is HTTP 200 with a JSON body. `game` is the
same `GameView` that `GET /games/:id` returns, so a client can open it straight away. Account
names are Hive names; a leading `@` and upper case are accepted and normalized.

| Call                                 | Body                    | Answer                                                                                  |
| ------------------------------------ | ----------------------- | --------------------------------------------------------------------------------------- |
| `GET /lobby`                         |                         | `{ seek, incoming, outgoing, codes }` (below): everything the player is waiting on      |
| `POST /lobby/seek`                   |                         | `{ "status": "waiting", "seek": OfferView }` or `{ "status": "matched", "game" }`       |
| `POST /lobby/seek/cancel`            |                         | `{ "ok": true }` (also fine if there was no seek)                                       |
| `POST /lobby/challenges`             | `{ "to": "bob" }`       | `{ "status": "sent", "challenge": ChallengeView }` or `{ "status": "matched", "game" }` |
| `POST /lobby/challenges/:id/accept`  |                         | `{ "status": "matched", "game" }` (only the challenged player)                          |
| `POST /lobby/challenges/:id/decline` |                         | `{ "ok": true }` (only the challenged player)                                           |
| `POST /lobby/challenges/:id/cancel`  |                         | `{ "ok": true }` (only the challenger)                                                  |
| `POST /lobby/codes`                  |                         | `{ "code": "XE9EGR", "createdAt", "expiresAt" }`                                        |
| `POST /lobby/codes/join`             | `{ "code": "xe9-egr" }` | `{ "status": "matched", "game" }`                                                       |
| `POST /lobby/codes/:code/cancel`     |                         | `{ "ok": true }` (only the owner)                                                       |

Shapes (times are epoch milliseconds):

```
GET /lobby ->
{
  "seek":     { "id", "createdAt", "expiresAt" } | null,
  "incoming": [ { "id", "with": "<who challenged you>", "createdAt", "expiresAt" } ],
  "outgoing": [ { "id", "with": "<who you challenged>", "createdAt", "expiresAt" } ],
  "codes":    [ { "code", "createdAt", "expiresAt" } ]
}
```

Behaviour a client can rely on:

- **Random match.** `seek` pairs the caller with whoever has waited longest; otherwise the caller's
  seek stays open (24 h). Asking again while waiting returns the same seek. When a seek is matched
  the waiting player is _not told_: their next `GET /lobby` shows `seek: null` and the game appears
  in `GET /games`. Clients should poll `/lobby` and `/games` (only games are pushed so far, see `/games/:id/stream`).
- **Challenge.** Open for 7 days, at most 10 open per player. Challenging the same person again
  returns the existing challenge. If they had already challenged you, your call _is_ the
  acceptance and answers `matched`. There is no check that the account exists on Hive.
- **Private code.** 6 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, valid 24 h, single use, at
  most 3 open per player. Joining is case-insensitive and ignores spaces and dashes.
- **Who starts / who is seat 0** is random for every game, whichever way it was created.
- **Errors** (`{ "error": code }`): `404 not_found` for a missing, expired or not-yours offer or
  a wrong code (deliberately the same answer); `400 same_player` (yourself, your own code) and
  `400 bad_request` (malformed name or body); `409 limit_reached`; `429 rate_limited` after 10
  wrong codes within 15 minutes (per account).

## Configuration

- `CUARENTA_JWT_SECRET`: at least 32 characters, random, never committed.
- Hive nodes default to `api.hive.blog`, `api.deathwing.me`, `anyx.io` (see `HiveRpcKeys`).
- Challenges are held in memory, so run a single instance (or move them to the store) before scaling out.

## Running it locally

```
cd server
yarn dev                      # DEV MODE on 127.0.0.1:3000, database ./data/dev.db
yarn client seek alice        # then: yarn client seek bob  -> a game for both
yarn client bot alice         # plays alice's games; run another for bob
```

`CUARENTA_DEV=1` lets any account name log in with a public test key (it refuses to start off
localhost or with `NODE_ENV=production`) and adds `POST /dev/games {a, b}` to start a game directly.
Client commands: `new list show play soplo bot token lobby seek cancel-seek challenge accept decline
code join`; `--url` points it elsewhere and `--key-env VAR` signs in with a real posting key held in
an environment variable. Dev mode uses a random token secret, so tokens die on restart.

## Code

- `auth.ts` challenge/verify/token logic, `hive.ts` signatures and key lookup, `jwt.ts` tokens.
- `http.ts` the routes as a plain function plus a thin `node:http` adapter.
- `service.ts`, `match.ts`, `store.ts` the games themselves (see their tests).
- `lobby.ts`, `offers.ts` seeks, challenges and codes; `routes.ts` is the whole route table.
- `main.ts`, `config.ts`, `dev.ts` start-up; `tools/client.ts` the command-line client.

Run the tests from the repository root with `yarn test`.
