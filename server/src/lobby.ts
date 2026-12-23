import { randomBytes, randomInt } from 'node:crypto';
import type { Offer, OfferStore } from './offers';
import {
  type GameService,
  type GameView,
  ServiceError,
  normalizeAccount,
} from './service';

const HOUR = 3_600_000;
/** No 0/O, 1/I/L: a code is read aloud and typed on a phone. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

export interface LobbyOptions {
  games: GameService;
  offers: OfferStore;
  now?: () => number;
  newId?: () => string;
  /** One random character index below `n`. Default: crypto. */
  randomIndex?: (n: number) => number;
  seekMs?: number;
  challengeMs?: number;
  codeMs?: number;
  maxChallenges?: number;
  maxCodes?: number;
  /** Wrong private codes tolerated per account per `joinWindowMs`. */
  maxBadCodes?: number;
  joinWindowMs?: number;
}

export type Matched = { status: 'matched'; game: GameView };

export interface OfferView {
  id: string;
  createdAt: number;
  expiresAt: number;
}
export interface ChallengeView extends OfferView {
  /** The other account: who challenged you, or who you challenged. */
  with: string;
}
export interface CodeView {
  code: string;
  createdAt: number;
  expiresAt: number;
}

/** Everything the player is waiting on. */
export interface LobbyView {
  seek: OfferView | null;
  incoming: ChallengeView[];
  outgoing: ChallengeView[];
  codes: CodeView[];
}

/**
 * How games get started: random matchmaking, challenging a friend, private codes. Each is an
 * offer in the store; accepting one deletes it and creates the game in the same synchronous
 * step, so an offer can never produce two games.
 */
export class LobbyService {
  private games: GameService;
  private offers: OfferStore;
  private now: () => number;
  private newId: () => string;
  private randomIndex: (n: number) => number;
  private seekMs: number;
  private challengeMs: number;
  private codeMs: number;
  private maxChallenges: number;
  private maxCodes: number;
  private maxBadCodes: number;
  private joinWindowMs: number;
  private badCodes = new Map<string, { start: number; count: number }>();

  constructor(opts: LobbyOptions) {
    this.games = opts.games;
    this.offers = opts.offers;
    this.now = opts.now ?? Date.now;
    this.newId = opts.newId ?? (() => randomBytes(9).toString('base64url'));
    this.randomIndex = opts.randomIndex ?? ((n) => randomInt(0, n));
    this.seekMs = opts.seekMs ?? 24 * HOUR;
    this.challengeMs = opts.challengeMs ?? 7 * 24 * HOUR;
    this.codeMs = opts.codeMs ?? 24 * HOUR;
    this.maxChallenges = opts.maxChallenges ?? 10;
    this.maxCodes = opts.maxCodes ?? 3;
    this.maxBadCodes = opts.maxBadCodes ?? 10;
    this.joinWindowMs = opts.joinWindowMs ?? 15 * 60_000;
  }

  /** What the player has open and what is waiting for their answer. */
  view(account: string): LobbyView {
    const me = normalizeAccount(account);
    const mine = this.live(me);
    const seek = mine.find((o) => o.kind === 'seek');
    const challenge = (o: Offer): ChallengeView => ({
      id: o.id,
      with: o.from === me ? o.to! : o.from,
      createdAt: o.createdAt,
      expiresAt: o.expiresAt,
    });
    return {
      seek: seek
        ? { id: seek.id, createdAt: seek.createdAt, expiresAt: seek.expiresAt }
        : null,
      incoming: mine
        .filter((o) => o.kind === 'challenge' && o.to === me)
        .map(challenge),
      outgoing: mine
        .filter((o) => o.kind === 'challenge' && o.from === me)
        .map(challenge),
      codes: mine
        .filter((o) => o.kind === 'code')
        .map((o) => ({
          code: o.code!,
          createdAt: o.createdAt,
          expiresAt: o.expiresAt,
        })),
    };
  }

  // ---- random matchmaking ----

  /**
   * Look for an opponent: the longest-waiting seeker is paired with this player. If nobody is
   * waiting, the player's own seek stays open (asking twice does not queue twice).
   */
  seek(account: string): Matched | { status: 'waiting'; seek: OfferView } {
    const me = normalizeAccount(account);
    const found = this.offers.oldestSeek(me, this.now());
    if (found) {
      // Whoever was waiting is matched, so their own seek is gone, and so is ours if we had one.
      this.offers.delete(found.id);
      this.dropSeeks(me);
      return { status: 'matched', game: this.games.createGame(me, found.from) };
    }
    const own = this.live(me).find((o) => o.kind === 'seek');
    if (own) return { status: 'waiting', seek: viewOf(own) };
    const now = this.now();
    const offer: Offer = {
      id: this.newId(),
      kind: 'seek',
      from: me,
      to: null,
      code: null,
      createdAt: now,
      expiresAt: now + this.seekMs,
    };
    this.offers.insert(offer);
    return { status: 'waiting', seek: viewOf(offer) };
  }

  cancelSeek(account: string): void {
    this.dropSeeks(normalizeAccount(account));
  }

  // ---- challenging a friend ----

  /**
   * Challenge a Hive account. If they have already challenged you, that is an acceptance and the
   * game starts now. Challenging the same account twice returns the first challenge.
   */
  challenge(
    account: string,
    target: string
  ): Matched | { status: 'sent'; challenge: ChallengeView } {
    const me = normalizeAccount(account);
    const them = normalizeAccount(target);
    if (me === them) throw new ServiceError('same_player');

    const mine = this.live(me);
    const reverse = mine.find(
      (o) => o.kind === 'challenge' && o.from === them && o.to === me
    );
    if (reverse) {
      this.offers.delete(reverse.id);
      return { status: 'matched', game: this.games.createGame(me, them) };
    }
    const sent = mine.filter((o) => o.kind === 'challenge' && o.from === me);
    const again = sent.find((o) => o.to === them);
    if (again) return { status: 'sent', challenge: challengeView(again, me) };
    if (sent.length >= this.maxChallenges)
      throw new ServiceError('limit_reached', 'too many open challenges');

    const now = this.now();
    const offer: Offer = {
      id: this.newId(),
      kind: 'challenge',
      from: me,
      to: them,
      code: null,
      createdAt: now,
      expiresAt: now + this.challengeMs,
    };
    this.offers.insert(offer);
    return { status: 'sent', challenge: challengeView(offer, me) };
  }

  /** Only the challenged player may accept. */
  accept(account: string, id: string): Matched {
    const me = normalizeAccount(account);
    const offer = this.challengeFor(id, me, 'to');
    this.offers.delete(offer.id);
    return { status: 'matched', game: this.games.createGame(me, offer.from) };
  }

  /** The challenged player says no. */
  decline(account: string, id: string): void {
    this.offers.delete(
      this.challengeFor(id, normalizeAccount(account), 'to').id
    );
  }

  /** The challenger takes it back. */
  cancelChallenge(account: string, id: string): void {
    this.offers.delete(
      this.challengeFor(id, normalizeAccount(account), 'from').id
    );
  }

  // ---- private codes ----

  createCode(account: string): CodeView {
    const me = normalizeAccount(account);
    const open = this.live(me).filter((o) => o.kind === 'code');
    if (open.length >= this.maxCodes)
      throw new ServiceError('limit_reached', 'too many open codes');
    const now = this.now();
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = this.randomCode();
      if (this.offers.findCode(code, now)) continue;
      const offer: Offer = {
        id: this.newId(),
        kind: 'code',
        from: me,
        to: null,
        code,
        createdAt: now,
        expiresAt: now + this.codeMs,
      };
      try {
        this.offers.insert(offer);
      } catch {
        continue; // an expired offer still holds the code: try another
      }
      return { code, createdAt: now, expiresAt: offer.expiresAt };
    }
    throw new Error('could not find a free code');
  }

  /** Play whoever made the code. A wrong code is a plain 404, and guessing is rate limited. */
  joinCode(account: string, rawCode: string): Matched {
    const me = normalizeAccount(account);
    this.checkGuessing(me);
    const offer = this.offers.findCode(normalizeCode(rawCode), this.now());
    if (!offer) {
      this.countBadCode(me);
      throw new ServiceError('not_found');
    }
    if (offer.from === me)
      throw new ServiceError('same_player', 'that is your own code');
    this.offers.delete(offer.id);
    return { status: 'matched', game: this.games.createGame(me, offer.from) };
  }

  cancelCode(account: string, rawCode: string): void {
    const me = normalizeAccount(account);
    const offer = this.offers.findCode(normalizeCode(rawCode), this.now());
    if (!offer || offer.from !== me) throw new ServiceError('not_found');
    this.offers.delete(offer.id);
  }

  /** Remove what has expired. Returns how many offers went. */
  sweep(): number {
    const now = this.now();
    for (const [k, v] of this.badCodes)
      if (now - v.start >= this.joinWindowMs) this.badCodes.delete(k);
    return this.offers.deleteExpired(now);
  }

  // ---- internals ----

  private live(account: string): Offer[] {
    const now = this.now();
    return this.offers.listByAccount(account).filter((o) => o.expiresAt > now);
  }

  private dropSeeks(account: string) {
    for (const o of this.offers.listByAccount(account))
      if (o.kind === 'seek' && o.from === account) this.offers.delete(o.id);
  }

  /** A live challenge the account is on the given end of. Anything else is simply "not found". */
  private challengeFor(id: string, account: string, end: 'to' | 'from') {
    const o = this.offers.get(id);
    if (
      !o ||
      o.kind !== 'challenge' ||
      o[end] !== account ||
      o.expiresAt <= this.now()
    )
      throw new ServiceError('not_found');
    return o;
  }

  private randomCode(): string {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++)
      code += CODE_ALPHABET[this.randomIndex(CODE_ALPHABET.length)];
    return code;
  }

  private checkGuessing(account: string) {
    const now = this.now();
    const h = this.badCodes.get(account);
    if (h && now - h.start < this.joinWindowMs && h.count >= this.maxBadCodes)
      throw new ServiceError('rate_limited', 'too many wrong codes, try later');
  }

  private countBadCode(account: string) {
    const now = this.now();
    const h = this.badCodes.get(account);
    if (!h || now - h.start >= this.joinWindowMs)
      this.badCodes.set(account, { start: now, count: 1 });
    else h.count += 1;
  }
}

/** People type codes in any case, with spaces or dashes. */
export const normalizeCode = (raw: string) =>
  raw.toUpperCase().replace(/[\s-]/g, '');

const viewOf = (o: Offer): OfferView => ({
  id: o.id,
  createdAt: o.createdAt,
  expiresAt: o.expiresAt,
});

const challengeView = (o: Offer, me: string): ChallengeView => ({
  ...viewOf(o),
  with: o.from === me ? o.to! : o.from,
});
