import { AuthError, type Authenticator } from './auth';
import { ServiceError } from './service';

export interface HttpRequest {
  method: string;
  /** Path only, without the query string. */
  path: string;
  /** Header names in lower case. */
  headers: Record<string, string | undefined>;
  /** Parsed JSON, or undefined when there was no body. */
  body?: unknown;
  /** Query string parameters. */
  query?: URLSearchParams;
  ip: string;
}

export interface HttpResponse {
  status: number;
  body: unknown;
  /**
   * Keep the connection open and send server-sent events instead of `body`. Called once with a
   * function that sends an event; returns what to do when the client has gone.
   */
  stream?: (send: () => void) => () => void;
}

/** What a handler is given. Authenticated handlers also get who is calling. */
export interface PublicContext {
  req: HttpRequest;
  params: Record<string, string>;
  query: URLSearchParams;
}
export interface UserContext extends PublicContext {
  /** The Hive account the token names. The only place a handler learns who is calling. */
  username: string;
}

type Reply = HttpResponse | Promise<HttpResponse>;

export type Route =
  | {
      method: string;
      path: string;
      access: 'public';
      /** Count against the per-address limit for login attempts. */
      limit?: 'login';
      handler: (ctx: PublicContext) => Reply;
    }
  | {
      method: string;
      path: string;
      access: 'user';
      handler: (ctx: UserContext) => Reply;
    };

/** A route anyone may call. Say so explicitly: the other kind is the default. */
export const publicRoute = (
  method: string,
  path: string,
  handler: (ctx: PublicContext) => Reply,
  limit?: 'login'
): Route => ({
  method,
  path,
  access: 'public',
  handler,
  ...(limit ? { limit } : {}),
});

/** A route that needs a valid token; the handler is given the account. */
export const userRoute = (
  method: string,
  path: string,
  handler: (ctx: UserContext) => Reply
): Route => ({ method, path, access: 'user', handler });

export const ok = (body: unknown): HttpResponse => ({ status: 200, body });

export const stream = (
  start: NonNullable<HttpResponse['stream']>
): HttpResponse => ({ status: 200, body: null, stream: start });

/** How errors from the game service look on the wire. */
const SERVICE_STATUS: Record<string, number> = {
  // A game you are not in looks exactly like a game that does not exist.
  not_found: 404,
  not_a_player: 404,
  not_your_turn: 409,
  game_over: 409,
  illegal_move: 422,
  bad_action: 400,
  same_player: 400,
  limit_reached: 409,
  rate_limited: 429,
};

export function errorResponse(
  e: unknown,
  log?: (line: string) => void
): HttpResponse {
  if (e instanceof AuthError) {
    return { status: e.status, body: { error: e.code, message: e.message } };
  }
  if (e instanceof ServiceError) {
    // Not being in a game and the game not existing must be indistinguishable.
    if (e.code === 'not_found' || e.code === 'not_a_player') {
      return { status: 404, body: { error: 'not_found' } };
    }
    return {
      status: SERVICE_STATUS[e.code] ?? 400,
      body: { error: e.code, message: e.message },
    };
  }
  log?.(`request failed: ${e instanceof Error ? e.message : e}`);
  return { status: 500, body: { error: 'internal' } };
}

const segments = (path: string) => path.split('/').filter(Boolean);

function match(pattern: string, path: string): Record<string, string> | null {
  const want = segments(pattern);
  const have = segments(path);
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    const h = have[i]!;
    if (w.startsWith(':')) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(h)) return null;
      params[w.slice(1)] = h;
    } else if (w !== h) {
      return null;
    }
  }
  return params;
}

export interface Limiter {
  allow(key: string): boolean;
}

export interface DispatchOptions {
  routes: readonly Route[];
  auth: Authenticator;
  loginLimiter: Limiter;
  log?: (line: string) => void;
}

/**
 * Finds the route and runs it. This is the one place tokens are checked: a route that is not
 * marked public is authenticated before its handler runs, and the handler is handed the verified
 * account. A handler never sees the token and cannot take identity from the request body.
 */
export function createDispatcher(opts: DispatchOptions) {
  const { routes, auth, loginLimiter, log } = opts;
  return async function dispatch(req: HttpRequest): Promise<HttpResponse> {
    try {
      const candidates = routes
        .map((route) => ({ route, params: match(route.path, req.path) }))
        .filter(
          (c): c is { route: Route; params: Record<string, string> } =>
            c.params !== null
        );
      if (candidates.length === 0)
        return { status: 404, body: { error: 'not_found' } };
      const hit = candidates.find((c) => c.route.method === req.method);
      if (!hit) return { status: 405, body: { error: 'method_not_allowed' } };

      const { route, params } = hit;
      const base = { req, params, query: req.query ?? new URLSearchParams() };

      if (route.access === 'public') {
        if (route.limit === 'login' && !loginLimiter.allow(req.ip))
          throw new AuthError('rate_limited');
        return await route.handler(base);
      }
      const username = auth.authenticate(req.headers.authorization);
      return await route.handler({ ...base, username });
    } catch (e) {
      return errorResponse(e, log);
    }
  };
}
