import type { Snapshot } from '../game';
import type { RendererEvent } from '../renderer';
import { moveFromIds } from '../game';
import { ApiError, type GameWatcher } from './client';
import type { GameUpdates, GameView } from './types';

/** The part of `CuarentaClient` a game needs; tests pass a fake. */
export interface RemoteGameApi {
  game(id: string): Promise<GameView>;
  updates(id: string, afterSeq?: number): Promise<GameUpdates>;
  play(id: string, move: { card: string; take?: string[] }): Promise<GameView>;
  soplo(id: string): Promise<GameView>;
  ronda(id: string): Promise<GameView>;
  resign(id: string): Promise<GameView>;
  /** Push: be told when the game changes. Without it the controller only polls. */
  watch?(id: string, watcher: GameWatcher): () => void;
}

export interface RemoteGameState {
  /** What the renderer should show now. Null until the game has loaded. */
  snapshot: Snapshot | null;
  /** Who we play, whose turn, the deadline, and the result once finished. */
  game: GameView | null;
  loading: boolean;
  /** The last thing that went wrong; cleared by the next success. */
  error: { code: string; message: string } | null;
}

export interface RemoteGameOptions {
  /**
   * How often to ask for the opponent's move when the server cannot push it. Default 4 s (4x
   * that on your own turn, or while moves are pushed).
   */
  pollMs?: number;
  /** If the renderer never reports an animation done, carry on after this long. Default 10 s. */
  animationTimeoutMs?: number;
  /**
   * The newest `seq` this device already showed. When the game opens, moves after it are
   * animated instead of the board just appearing.
   */
  lastSeenSeq?: number;
  onChange: (state: RemoteGameState) => void;
}

/**
 * Plays one server game for a renderer, with no React in it.
 *
 * The server is the only authority: a move is sent, and the board changes when the server's
 * snapshot for it comes back. Snapshots (ours and the opponent's, including several that piled up
 * while the app was closed) are handed to the renderer one at a time, each after the last has
 * finished animating, so a move made while you were away plays out in order.
 */
export class RemoteGameController {
  private state: RemoteGameState = {
    snapshot: null,
    game: null,
    loading: true,
    error: null,
  };
  private opts: Required<Omit<RemoteGameOptions, 'lastSeenSeq'>> &
    Pick<RemoteGameOptions, 'lastSeenSeq'>;
  private queue: Snapshot[] = [];
  /** The newest seq we have asked the server for (shown, queued or being shown). */
  private known: number | null = null;
  /** The seq the renderer is animating now, if any. */
  private animating: number | null = null;
  private animationTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false; // a request that changes or reads the game is in flight
  private stopped = false;
  /** In the background: no polling until `refresh()`. */
  private paused = false;
  /** Stops watching, while we are. */
  private unwatch: (() => void) | null = null;
  /** The server is pushing changes to us right now. */
  private live = false;

  constructor(
    private api: RemoteGameApi,
    private id: string,
    opts: RemoteGameOptions
  ) {
    this.opts = { pollMs: 4000, animationTimeoutMs: 10_000, ...opts };
  }

  get current() {
    return this.state;
  }

  async start() {
    this.stopped = false;
    try {
      const game = await this.api.game(this.id);
      if (this.stopped) return;
      const seen = this.opts.lastSeenSeq;
      const latest = game.snapshot.seq;
      if (seen !== undefined && seen >= 0 && seen < latest) {
        // Show the position we last saw, then play what happened since. Without that position
        // the first missed move would have nothing to start from.
        this.known = seen - 1;
        this.set({ game, loading: false, error: null });
        await this.fetchUpdates(seen);
      } else {
        this.known = latest;
        // Only a brand new game shows its deal; an old position just appears.
        const snapshot =
          latest === 0 ? game.snapshot : { ...game.snapshot, events: [] };
        this.set({ snapshot, game, loading: false, error: null });
      }
    } catch (e) {
      if (this.stopped) return;
      this.fail(e);
      this.set({ loading: false });
    }
    this.watch();
    this.schedulePoll();
  }

  stop() {
    this.stopped = true;
    this.stopWatching();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.animationTimer) clearTimeout(this.animationTimer);
    this.pollTimer = this.animationTimer = null;
  }

  /** Stop polling while the app is in the background. `refresh()` starts it again. */
  pause() {
    this.paused = true;
    this.stopWatching();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  /** Ask the server now (pull to refresh, app back in the foreground). */
  async refresh() {
    if (this.stopped) return;
    this.paused = false;
    if (this.state.snapshot === null) return this.start();
    await this.fetchUpdates();
    this.watch();
    this.schedulePoll();
  }

  /** What the renderer reports: a move, a soplo or ronda claim, or an animation finishing. */
  onGameEvent = (e: RendererEvent) => {
    if (e.type === 'animationsDone') return this.animationDone(e.seq);
    if (e.type !== 'play' && e.type !== 'soplo' && e.type !== 'ronda') return;
    void this.submit(e);
  };

  async resign() {
    await this.act(() => this.api.resign(this.id));
  }

  // ---- internals ----

  private watch() {
    const { game } = this.state;
    if (this.unwatch || this.stopped || this.paused) return;
    if (!this.api.watch || !game || game.status === 'finished') return;
    this.unwatch = this.api.watch(this.id, {
      onChange: () => void this.fetchUpdates(),
      onLive: (live) => {
        this.live = live;
        this.schedulePoll();
      },
    });
  }

  private stopWatching() {
    this.unwatch?.();
    this.unwatch = null;
    this.live = false;
  }

  private async submit(e: RendererEvent) {
    const game = this.state.game;
    const ok =
      game !== null &&
      game.status === 'active' &&
      game.yourTurn &&
      !this.busy &&
      this.animating === null &&
      this.queue.length === 0;
    if (!ok) return this.putCardBack();
    try {
      // Reject nonsense ids here rather than sending them.
      if (e.type === 'play') moveFromIds(e);
    } catch {
      return this.putCardBack();
    }
    const done = await this.act(() =>
      e.type === 'soplo'
        ? this.api.soplo(this.id)
        : e.type === 'ronda'
          ? this.api.ronda(this.id)
          : this.api.play(this.id, {
              card: e.type === 'play' ? e.card : '',
              ...(e.type === 'play' && e.take ? { take: e.take } : {}),
            })
    );
    if (!done) this.putCardBack();
  }

  /** Run one request that answers with the new game; then fetch the snapshots it produced. */
  private async act(run: () => Promise<GameView>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const game = await run();
      if (this.stopped) return true;
      this.set({ game, error: null });
      this.busy = false;
      await this.fetchUpdates();
      return true;
    } catch (e) {
      this.busy = false;
      if (this.stopped) return false;
      this.fail(e);
      // The position may have moved on without us (their move, a timeout): catch up.
      if (
        e instanceof ApiError &&
        ['not_your_turn', 'game_over'].includes(e.code)
      )
        await this.fetchUpdates();
      return false;
    } finally {
      this.busy = false;
      this.schedulePoll();
    }
  }

  /** Fetch what we have not seen and queue it for the renderer. `seen` is shown without its events. */
  private async fetchUpdates(seen?: number) {
    if (this.busy && this.state.snapshot === null) return;
    try {
      const out = await this.api.updates(
        this.id,
        this.known === null ? undefined : this.known
      );
      if (this.stopped) return;
      for (const s of out.snapshots) {
        if (this.known === null || s.seq > this.known) {
          this.queue.push(s.seq === seen ? { ...s, events: [] } : s);
          this.known = s.seq;
        }
      }
      // Answers can cross on the way: never go back to an older view of the game.
      const newer = out.game.updatedAt >= (this.state.game?.updatedAt ?? 0);
      this.set({ ...(newer ? { game: out.game } : {}), error: null });
      if (this.state.game?.status === 'finished') this.stopWatching();
      this.pump();
    } catch (e) {
      if (!this.stopped) this.fail(e);
    }
  }

  /** Give the renderer the next snapshot if it is idle. */
  private pump() {
    if (this.animating !== null) return;
    const next = this.queue.shift();
    if (!next) return;
    this.animating = next.seq;
    this.set({ snapshot: next });
    if (this.animationTimer) clearTimeout(this.animationTimer);
    this.animationTimer = setTimeout(() => {
      this.animationTimer = null;
      this.animating = null;
      this.pump();
    }, this.opts.animationTimeoutMs);
  }

  private animationDone(seq: number) {
    if (this.animating === null || seq < this.animating) return;
    this.animating = null;
    if (this.animationTimer) clearTimeout(this.animationTimer);
    this.animationTimer = null;
    this.pump();
  }

  /** Same position, no events, a new object: the renderer returns the dragged card to the hand. */
  private putCardBack() {
    const s = this.state.snapshot;
    if (s) this.set({ snapshot: { ...s, events: [] } });
  }

  private schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    const game = this.state.game;
    if (
      this.stopped ||
      this.paused ||
      (game &&
        game.status === 'finished' &&
        this.queue.length === 0 &&
        this.animating === null)
    )
      return;
    const wait =
      game?.yourTurn || this.live ? this.opts.pollMs * 4 : this.opts.pollMs;
    this.pollTimer = setTimeout(async () => {
      this.pollTimer = null;
      if (!this.busy) await this.fetchUpdates();
      this.schedulePoll();
    }, wait);
  }

  private fail(e: unknown) {
    const code = e instanceof ApiError ? e.code : 'network';
    this.set({
      error: { code, message: e instanceof Error ? e.message : String(e) },
    });
  }

  private set(patch: Partial<RemoteGameState>) {
    this.state = { ...this.state, ...patch };
    this.opts.onChange(this.state);
  }
}
