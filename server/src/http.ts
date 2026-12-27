import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from 'node:http';
import { AuthError, type Authenticator } from './auth';
import type { Route } from './router';
import { buildRoutes } from './routes';
import { type HttpResponse, createDispatcher, errorResponse } from './router';
import type { LobbyService } from './lobby';
import type { GameService } from './service';

export type { HttpRequest, HttpResponse } from './router';

/** At most `limit` requests per `windowMs` for each key. */
export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
    private now: () => number = Date.now
  ) {}

  allow(key: string): boolean {
    const now = this.now();
    if (this.hits.size > 10_000) {
      for (const [k, h] of this.hits)
        if (now - h.start >= this.windowMs) this.hits.delete(k);
    }
    const hit = this.hits.get(key);
    if (!hit || now - hit.start >= this.windowMs) {
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    hit.count += 1;
    return hit.count <= this.limit;
  }
}

export interface ApiOptions {
  auth: Authenticator;
  games: GameService;
  lobby: LobbyService;
  /** Applied to the login endpoints, per client address. Default 30 a minute. */
  loginLimiter?: RateLimiter;
  /** Where unexpected errors are reported; the client only ever sees "internal". */
  log?: (line: string) => void;
  /** More routes, for local testing. */
  extraRoutes?: Route[];
}

/** The whole API as a plain function, so it can be tested without a socket. */
export function createApi(opts: ApiOptions) {
  const routes = [
    ...buildRoutes({ auth: opts.auth, games: opts.games, lobby: opts.lobby }),
    ...(opts.extraRoutes ?? []),
  ];
  const dispatch = createDispatcher({
    routes,
    auth: opts.auth,
    loginLimiter: opts.loginLimiter ?? new RateLimiter(30, 60_000),
    ...(opts.log ? { log: opts.log } : {}),
  });
  /** What the server exposes, for checks and docs. */
  const describe = () =>
    routes.map((r) => ({ method: r.method, path: r.path, access: r.access }));
  return Object.assign(dispatch, { routes: describe });
}

export type Api = ReturnType<typeof createApi>;

const MAX_BODY = 16 * 1024;

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        // Answer 400, then hang up; don't keep reading what is being thrown at us.
        reject(new AuthError('bad_request', 'body too large'));
        req.removeAllListeners('data');
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (size === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AuthError('bad_request', 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export interface ServeOptions {
  /** Take the client address from X-Forwarded-For. Only behind a proxy you control. */
  trustProxy?: boolean;
  log?: (line: string) => void;
  /** How often a quiet stream sends a comment, so proxies keep it open. Default 20 s. */
  heartbeatMs?: number;
  /** A stream is ended after this long; the client reconnects with a fresh token. Default 30 min. */
  streamMs?: number;
}

function sendStream(
  req: IncomingMessage,
  res: ServerResponse,
  start: NonNullable<HttpResponse['stream']>,
  opts: ServeOptions
) {
  if (req.socket.destroyed) return; // gone before we answered
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no', // nginx: pass events on at once
  });
  res.write(': connected\n\n');
  const stop = start(() => res.write('data: changed\n\n'));
  const beat = setInterval(
    () => res.write(': still here\n\n'),
    opts.heartbeatMs ?? 20_000
  );
  const life = setTimeout(() => res.end(), opts.streamMs ?? 30 * 60_000);
  res.on('close', () => {
    clearInterval(beat);
    clearTimeout(life);
    stop();
  });
}

/** The thin Node adapter: parse the request, call the API, write the JSON answer. */
export function serve(api: Api, opts: ServeOptions = {}): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let out: HttpResponse;
    let oversize = false;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const forwarded = opts.trustProxy
        ? req.headers['x-forwarded-for']
        : undefined;
      const ip =
        (Array.isArray(forwarded) ? forwarded[0] : forwarded)
          ?.split(',')[0]
          ?.trim() ??
        req.socket.remoteAddress ??
        'unknown';
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers))
        headers[k] = Array.isArray(v) ? v.join(', ') : v;
      const body =
        req.method === 'POST' || req.method === 'PUT'
          ? await readBody(req)
          : undefined;
      out = await api({
        method: req.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
        headers,
        body,
        ip,
      });
    } catch (e) {
      oversize = e instanceof AuthError && e.message === 'body too large';
      out = errorResponse(e, opts.log);
    }
    if (out.stream) return sendStream(req, res, out.stream, opts);
    res.writeHead(out.status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...(oversize ? { connection: 'close' } : {}),
    });
    res.end(JSON.stringify(out.body), () => {
      if (oversize) req.socket.destroy();
    });
  });
}
