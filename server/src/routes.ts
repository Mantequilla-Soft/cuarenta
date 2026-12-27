import { type Authenticator, AuthError, parseAccount } from './auth';
import type { LobbyService } from './lobby';
import { type GameService, ServiceError } from './service';
import type { WireAction } from './match';
import { ok, publicRoute, stream, userRoute, type Route } from './router';

const asObject = (body: unknown): Record<string, unknown> => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthError('bad_request', 'a JSON object is required');
  }
  return body as Record<string, unknown>;
};

const CARD = /^(clubs|diamonds|hearts|spades)_(A|[2-7]|J|Q|K)$/;

/** `{ "soplo": true }`, `{ "ronda": true }` or `{ "card": "clubs_7", "take": ["hearts_3"] }`, nothing else. */
export function parseAction(body: unknown): WireAction {
  const o = asObject(body);
  if ('soplo' in o) {
    if (o.soplo !== true || Object.keys(o).length !== 1)
      throw new ServiceError('bad_action', 'not a soplo claim');
    return { soplo: true };
  }
  if ('ronda' in o) {
    if (o.ronda !== true || Object.keys(o).length !== 1)
      throw new ServiceError('bad_action', 'not a ronda claim');
    return { ronda: true };
  }
  const { card, take, ...rest } = o;
  if (Object.keys(rest).length > 0)
    throw new ServiceError('bad_action', 'unexpected fields');
  if (typeof card !== 'string' || !CARD.test(card))
    throw new ServiceError('bad_action', 'unknown card');
  if (take === undefined) return { card };
  if (
    !Array.isArray(take) ||
    take.length > 20 ||
    !take.every((t) => typeof t === 'string' && CARD.test(t))
  ) {
    throw new ServiceError('bad_action', 'take must be a list of cards');
  }
  return { card, take: take as string[] };
}

function parseCode(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 32)
    throw new AuthError('bad_request', 'code must be a string');
  return raw;
}

function parseAfter(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  if (!/^-?\d{1,9}$/.test(raw))
    throw new AuthError('bad_request', 'after must be a number');
  return Number(raw);
}

/** Streams one account may hold open at once: a few devices, and connections not yet noticed dead. */
const MAX_STREAMS = 6;

/**
 * Every route the server has. Routes are authenticated unless marked public, and an
 * authenticated handler is told who is calling by the dispatcher, never by the request.
 */
export function buildRoutes(deps: {
  auth: Authenticator;
  games: GameService;
  lobby: LobbyService;
}): Route[] {
  const { auth, games, lobby } = deps;
  const open = new Map<string, number>();
  return [
    publicRoute('GET', '/health', () => ok({ ok: true })),

    // ---- login: public because there is no token yet; the signature is the proof ----
    publicRoute(
      'POST',
      '/auth/challenge',
      ({ req }) => ok(auth.issueChallenge(asObject(req.body).username)),
      'login'
    ),
    publicRoute(
      'POST',
      '/auth/verify',
      async ({ req }) => {
        const { username, challenge, signature } = asObject(req.body);
        return ok(await auth.verify(username, challenge, signature));
      },
      'login'
    ),

    // ---- everything below needs a token ----
    userRoute('GET', '/me', ({ username }) => ok({ username })),

    userRoute('GET', '/games', ({ username }) =>
      ok({ games: games.list(username) })
    ),
    userRoute('GET', '/games/:id', ({ username, params }) =>
      ok(games.get(params.id!, username))
    ),
    userRoute('GET', '/games/:id/updates', ({ username, params, query }) =>
      ok(games.updates(params.id!, username, parseAfter(query.get('after'))))
    ),
    // An event says only that the game changed; the client then asks for `updates`. So there is
    // one place that decides what a player may see, and a missed event costs nothing.
    userRoute('GET', '/games/:id/stream', ({ username, params }) => {
      games.get(params.id!, username); // not your game: 404 before anything is opened
      if ((open.get(username) ?? 0) >= MAX_STREAMS)
        throw new ServiceError('limit_reached', 'too many open streams');
      return stream((send) => {
        const unwatch = games.watch(params.id!, username, send);
        open.set(username, (open.get(username) ?? 0) + 1);
        return () => {
          unwatch();
          const left = open.get(username)! - 1;
          if (left > 0) open.set(username, left);
          else open.delete(username);
        };
      });
    }),
    userRoute('POST', '/games/:id/actions', ({ username, params, req }) =>
      ok(games.submit(params.id!, username, parseAction(req.body)))
    ),
    userRoute('POST', '/games/:id/resign', ({ username, params }) =>
      ok(games.resign(params.id!, username))
    ),

    // ---- the lobby: how games get started ----
    userRoute('GET', '/lobby', ({ username }) => ok(lobby.view(username))),

    // random matchmaking
    userRoute('POST', '/lobby/seek', ({ username }) =>
      ok(lobby.seek(username))
    ),
    userRoute('POST', '/lobby/seek/cancel', ({ username }) => {
      lobby.cancelSeek(username);
      return ok({ ok: true });
    }),

    // a friend, by Hive username
    userRoute('POST', '/lobby/challenges', ({ username, req }) =>
      ok(lobby.challenge(username, parseAccount(asObject(req.body).to)))
    ),
    userRoute('POST', '/lobby/challenges/:id/accept', ({ username, params }) =>
      ok(lobby.accept(username, params.id!))
    ),
    userRoute(
      'POST',
      '/lobby/challenges/:id/decline',
      ({ username, params }) => {
        lobby.decline(username, params.id!);
        return ok({ ok: true });
      }
    ),
    userRoute(
      'POST',
      '/lobby/challenges/:id/cancel',
      ({ username, params }) => {
        lobby.cancelChallenge(username, params.id!);
        return ok({ ok: true });
      }
    ),

    // private codes
    userRoute('POST', '/lobby/codes', ({ username }) =>
      ok(lobby.createCode(username))
    ),
    userRoute('POST', '/lobby/codes/join', ({ username, req }) =>
      ok(lobby.joinCode(username, parseCode(asObject(req.body).code)))
    ),
    userRoute('POST', '/lobby/codes/:code/cancel', ({ username, params }) => {
      lobby.cancelCode(username, params.code!);
      return ok({ ok: true });
    }),
  ];
}
