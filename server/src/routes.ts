import { type Authenticator, AuthError } from './auth';
import { type GameService, ServiceError } from './service';
import type { WireAction } from './match';
import { ok, publicRoute, userRoute, type Route } from './router';

const asObject = (body: unknown): Record<string, unknown> => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AuthError('bad_request', 'a JSON object is required');
  }
  return body as Record<string, unknown>;
};

const CARD = /^(clubs|diamonds|hearts|spades)_(A|[2-7]|J|Q|K)$/;

/** `{ "soplo": true }` or `{ "card": "clubs_7", "take": ["hearts_3"] }`, nothing else. */
export function parseAction(body: unknown): WireAction {
  const o = asObject(body);
  if ('soplo' in o) {
    if (o.soplo !== true || Object.keys(o).length !== 1)
      throw new ServiceError('bad_action', 'not a soplo claim');
    return { soplo: true };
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

function parseAfter(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  if (!/^-?\d{1,9}$/.test(raw))
    throw new AuthError('bad_request', 'after must be a number');
  return Number(raw);
}

/**
 * Every route the server has. Routes are authenticated unless marked public, and an
 * authenticated handler is told who is calling by the dispatcher, never by the request.
 */
export function buildRoutes(deps: {
  auth: Authenticator;
  games: GameService;
}): Route[] {
  const { auth, games } = deps;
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
    userRoute('POST', '/games/:id/actions', ({ username, params, req }) =>
      ok(games.submit(params.id!, username, parseAction(req.body)))
    ),
    userRoute('POST', '/games/:id/resign', ({ username, params }) =>
      ok(games.resign(params.id!, username))
    ),
  ];
}
