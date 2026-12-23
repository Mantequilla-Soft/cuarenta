import type { MoveIds } from '../game';
import type {
  ChallengeResult,
  CodeView,
  GameUpdates,
  GameView,
  LobbyView,
  Matched,
  SeekResult,
} from './types';

/** The server refused, or could not be reached (`status` 0, `code` "network"). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string
  ) {
    super(message ?? code);
  }
}

export interface ClientOptions {
  /** e.g. `https://menosoft.xyz/cuarenta`, with no trailing slash needed. */
  baseUrl: string;
  /** The Hive account. */
  username: string;
  /**
   * Signs the login challenge with the account's posting key and returns the signature as hex:
   * 65 bytes `[recovery + 31, r, s]` over `sha256(challenge)`. In Snapie this is Keychain's
   * `requestSignBuffer`. The library never sees a key.
   */
  sign: (challenge: string) => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
}

/** A token this close to expiring is replaced before use. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * The server's API with login handled: the token is minted on first use, cached, and re-signed
 * silently shortly before it expires (there is no refresh token). One request in flight at a
 * time asks for a new token.
 */
export class CuarentaClient {
  private base: string;
  private f: typeof fetch;
  private now: () => number;
  private token: { value: string; expiresAt: number } | null = null;
  private minting: Promise<string> | null = null;

  constructor(private opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.f = opts.fetch ?? ((...a) => fetch(...a));
    this.now = opts.now ?? Date.now;
  }

  get username() {
    return this.opts.username;
  }

  /** Forget the token, e.g. on sign-out. */
  logout() {
    this.token = null;
  }

  // ---- games ----
  games = () => this.get<{ games: GameView[] }>('/games').then((r) => r.games);
  game = (id: string) => this.get<GameView>(`/games/${enc(id)}`);
  updates = (id: string, afterSeq?: number) =>
    this.get<GameUpdates>(
      `/games/${enc(id)}/updates${afterSeq === undefined ? '' : `?after=${afterSeq}`}`
    );
  play = (id: string, move: MoveIds) =>
    this.post<GameView>(`/games/${enc(id)}/actions`, {
      card: move.card,
      ...(move.take ? { take: move.take } : {}),
    });
  soplo = (id: string) =>
    this.post<GameView>(`/games/${enc(id)}/actions`, { soplo: true });
  ronda = (id: string) =>
    this.post<GameView>(`/games/${enc(id)}/actions`, { ronda: true });
  resign = (id: string) => this.post<GameView>(`/games/${enc(id)}/resign`);

  // ---- lobby ----
  lobby = () => this.get<LobbyView>('/lobby');
  seek = () => this.post<SeekResult>('/lobby/seek');
  cancelSeek = () => this.post<{ ok: true }>('/lobby/seek/cancel');
  challenge = (to: string) =>
    this.post<ChallengeResult>('/lobby/challenges', { to });
  acceptChallenge = (id: string) =>
    this.post<Matched>(`/lobby/challenges/${enc(id)}/accept`);
  declineChallenge = (id: string) =>
    this.post<{ ok: true }>(`/lobby/challenges/${enc(id)}/decline`);
  cancelChallenge = (id: string) =>
    this.post<{ ok: true }>(`/lobby/challenges/${enc(id)}/cancel`);
  createCode = () => this.post<CodeView>('/lobby/codes');
  joinCode = (code: string) =>
    this.post<Matched>('/lobby/codes/join', { code });
  cancelCode = (code: string) =>
    this.post<{ ok: true }>(`/lobby/codes/${enc(code)}/cancel`);

  // ---- plumbing ----
  private get<T>(path: string) {
    return this.request<T>('GET', path);
  }
  private post<T>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body ?? {});
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    retried = false
  ): Promise<T> {
    const token = await this.getToken();
    const res = await this.send(method, path, body, token);
    // A token the server no longer accepts (restart, clock skew): sign in again, once.
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.request<T>(method, path, body, true);
    }
    return this.unwrap<T>(res);
  }

  private async send(
    method: string,
    path: string,
    body: unknown,
    token?: string
  ): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await this.f(this.base + path, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ApiError(
        0,
        'network',
        e instanceof Error ? e.message : 'network'
      );
    }
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      // not JSON: leave null
    }
    return { status: res.status, json };
  }

  private unwrap<T>(res: { status: number; json: any }): T {
    if (res.status >= 200 && res.status < 300) return res.json as T;
    throw new ApiError(
      res.status,
      typeof res.json?.error === 'string' ? res.json.error : 'http_error',
      res.json?.message
    );
  }

  /** A token with enough life left, signing in if there is none. */
  private getToken(): Promise<string> {
    const t = this.token;
    if (t && t.expiresAt - this.now() > REFRESH_MARGIN_MS)
      return Promise.resolve(t.value);
    this.minting ??= this.mint().finally(() => {
      this.minting = null;
    });
    return this.minting;
  }

  /** Challenge, sign, verify. */
  private async mint(): Promise<string> {
    const { username } = this.opts;
    const c = this.unwrap<{ challenge: string }>(
      await this.send('POST', '/auth/challenge', { username })
    );
    const signature = await this.opts.sign(c.challenge);
    const v = this.unwrap<{ token: string; expiresAt: number }>(
      await this.send('POST', '/auth/verify', {
        username,
        challenge: c.challenge,
        signature,
      })
    );
    this.token = { value: v.token, expiresAt: v.expiresAt };
    return v.token;
  }
}

const enc = encodeURIComponent;
