# Cuarenta server

The authoritative game server: it runs the same rules engine as the app (`../src/game`), keeps
games in SQLite, and logs players in with their Hive posting key.

## Login (same wire protocol as Snapie's `/api/chat/auth/*`)

| Call | Body | Answer |
| --- | --- | --- |
| `POST /auth/challenge` | `{ "username": "alice" }` | `{ "challenge", "expiresAt" }` |
| `POST /auth/verify` | `{ "username", "challenge", "signature" }` | `{ "token", "username", "expiresAt" }` |
| `GET /me` (Bearer) | | `{ "username" }` |
| `GET /health` | | `{ "ok": true }` |

- `signature` is hex of 65 bytes, `[recovery + 31, r (32), s (32)]`, over `sha256(challenge)`: what
  Hive Keychain's `requestSignBuffer` returns and what Snapie's `pointsAuthService` produces.
- The server recovers the public key from the signature and checks it is a posting key (with enough
  weight) of that account on Hive. Delegated posting authority (`account_auths`) is not honoured.
- A challenge is answerable **once** and lives 5 minutes. The token is an HS256 JWT valid for
  1 hour; there is no refresh token. Clients re-sign silently, like Snapie's do.
- Errors are `{ "error": code }`: `expired` (401) means "sign in again", `unavailable` (503) means
  Hive could not be reached, `rate_limited` (429) applies to the two login calls.

## Games (all need `Authorization: Bearer <token>`)

| Call | Does |
| --- | --- |
| `GET /games` | The caller's games: theirs to move first, finished last. |
| `GET /games/:id` | One game, as the caller sees it (their hand, never the opponent's). |
| `GET /games/:id/updates?after=N` | The snapshots after `seq` N, oldest first, to animate what was missed. |
| `POST /games/:id/actions` | `{ "card": "clubs_7", "take": ["hearts_3"] }` or `{ "soplo": true }`. |
| `POST /games/:id/resign` | Concede. |

- Routes are authenticated unless declared `publicRoute`. The dispatcher (`router.ts`) checks the
  token and hands the handler the account; the account is never read from a body or a URL.
- A game you are not in answers exactly like one that does not exist (404).
- Errors: 409 not your turn / game over, 422 illegal move, 400 malformed request.
- Creating games (random match, challenging a friend, private codes) is the lobby: not built yet.

## Configuration

- `CUARENTA_JWT_SECRET`: at least 32 characters, random, never committed.
- Hive nodes default to `api.hive.blog`, `api.deathwing.me`, `anyx.io` (see `HiveRpcKeys`).
- Challenges are held in memory, so run a single instance (or move them to the store) before scaling out.

## Code

- `auth.ts` challenge/verify/token logic, `hive.ts` signatures and key lookup, `jwt.ts` tokens.
- `http.ts` the routes as a plain function plus a thin `node:http` adapter.
- `service.ts`, `match.ts`, `store.ts` the games themselves (see their tests).

Run the tests from the repository root with `yarn test`.
