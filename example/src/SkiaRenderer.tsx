import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image as RNImage,
  type LayoutChangeEvent,
  type LayoutRectangle,
  PixelRatio,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Canvas,
  RoundedRect,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia';
import {
  type GameRendererProps,
  type Side,
  type Snapshot,
  type SnapshotEvent,
} from '@mantequilla-soft/cuarenta';
import { withTiming } from 'react-native-reanimated';
import { Banner } from './Banner';
import { CARD_SOURCES } from './cardImages';
import { createChoreographer } from './choreographer';
import { planChoreography } from './choreography';
import { RoundTally } from './RoundTally';
import { FlyingPoints, ScoreBadge } from './ScoreBadge';
import { SpriteOutline, SpriteView } from './SpriteView';
import { createSpriteStore } from './sprites';
import type { Pt, Tally } from './choreography';
import {
  type Slots,
  computeLayout,
  moveSlot,
  targetsFromLayout,
} from './tableLayout';
import { type DragState, touchEnd, touchMove, touchStart } from './touchLogic';

async function loadImages(): Promise<Record<string, SkImage>> {
  const entries = await Promise.all(
    Object.entries(CARD_SOURCES).map(async ([name, source]) => {
      const resolved = RNImage.resolveAssetSource(source);
      if (!resolved) throw new Error(`no asset source for ${name}`);
      const data = await Skia.Data.fromURI(resolved.uri);
      const image = Skia.Image.MakeImageFromEncoded(data);
      if (!image) throw new Error(`could not decode ${name}`);
      return [name, image] as const;
    })
  );
  return Object.fromEntries(entries);
}

/** One line describing what just happened, from my point of view. */
function describe(events: SnapshotEvent[]): string {
  const who = (by: 'me' | 'opp') => (by === 'me' ? 'You' : 'Opponent');
  const parts: string[] = [];
  for (const e of events) {
    switch (e.type) {
      case 'deal':
        parts.push('Dealt');
        break;
      case 'drop':
        parts.push(`${who(e.by)} played ${e.card.replace('_', ' ')}`);
        break;
      case 'capture':
        parts.push(`${who(e.by)} took ${e.captured.length} (${e.via})`);
        break;
      case 'soplo':
        parts.push(`${who(e.by)}: soplo, took ${e.cards.length}`);
        break;
      case 'caida':
        parts.push(`${who(e.by)}: caída +${e.points}`);
        break;
      case 'blocked':
        parts.push(`${who(e.by)}: on 38, ${e.points} points do not count`);
        break;
      case 'limpia':
        parts.push(`${who(e.by)}: limpia +${e.points}`);
        break;
      case 'ronda':
        parts.push(`${who(e.by)}: ronda +${e.points}`);
        break;
      case 'rondaCaida':
        parts.push(`${who(e.by)}: caída on a ronda, game over`);
        break;
      case 'roundEnd':
        parts.push(`Round over (${e.cardCounts.me}–${e.cardCounts.opp} cards)`);
        break;
      case 'gameOver':
        parts.push(e.winner === 'me' ? 'You win!' : 'Opponent wins');
        break;
    }
  }
  return parts.join(' · ');
}

const NONE: Record<Side, number> = { me: 0, opp: 0 };
type Frame = 'opp' | 'table' | 'bottom';
const middle = (r: LayoutRectangle) => r.y + r.height / 2;
/** Size of the number on a capture pile. */
const COUNT = 34;

/** How long a card takes to return to the hand. */
const SNAP_BACK_MS = 220;

/** Hand cards that cannot be played right now are drawn dim. */
const dimmedOf = (
  snapshot: Snapshot,
  preselected: readonly string[]
): Set<string> =>
  new Set([
    ...snapshot.hand
      .filter((c) => snapshot.turn !== 'me' || c.moves.length === 0)
      .map((c) => c.id),
    // Preselected table cards are dimmed to show they are marked for taking.
    ...preselected,
  ]);

/**
 * Skia renderer. Every card is a persistent sprite. Each snapshot is turned into a choreography
 * (deal, play, capture sweep, flourishes) from its events, and animations queue so an update that
 * arrives mid-animation waits its turn. Cards only appear in place when a game is first opened;
 * a missed update or a new screen size makes them glide to where they belong.
 * It never imports the rules engine, only the snapshot and the card-id helpers.
 */
export default function SkiaRenderer({
  snapshot,
  onGameEvent,
  style,
}: GameRendererProps) {
  const [images, setImages] = useState<Record<string, SkImage> | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  /** Table cards the player has marked (by tapping) to be taken with the next card played. */
  const [preselected, setPreselected] = useState<string[]>([]);
  /** Table cards the dragged card is currently lying on. */
  const [covered, setCovered] = useState<string[]>([]);
  /** Cards the opponent is taking, outlined just before they go. */
  const [taking, setTaking] = useState<readonly string[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    text: string | null;
    id: number;
    by?: Side | undefined;
  }>({ text: null, id: 0 });
  /** The score and piles as the table shows them now: behind the snapshot while it animates. */
  const [shown, setShown] = useState({ scores: NONE, captured: NONE });
  /** Changes when a game is opened part-way: new badges start at the score, without counting. */
  const [opened, setOpened] = useState(0);
  const totals = useRef(new Map<number, typeof shown>());
  const [flight, setFlight] = useState<{
    id: number;
    side: Side;
    points: number;
  }>({ id: 0, side: 'me', points: 0 });
  const [tally, setTally] = useState<Tally | null>(null);
  const [frames, setFrames] = useState<Partial<Record<Frame, LayoutRectangle>>>(
    {}
  );
  const measure = (name: Frame) => (e: LayoutChangeEvent) => {
    const { layout: frame } = e.nativeEvent;
    setFrames((f) => ({ ...f, [name]: frame }));
  };

  const drag = useRef<DragState | null>(null);
  const tapped = useRef<{ id: string | null } | null>(null);
  const coveredKey = useRef('');
  const restoreAfter = useRef<string | null>(null);
  const onGameEventRef = useRef(onGameEvent);
  useEffect(() => {
    onGameEventRef.current = onGameEvent;
  }, [onGameEvent]);

  useEffect(() => {
    let alive = true;
    loadImages().then(
      (loaded) => {
        if (!alive) return;
        setImages(loaded);
        onGameEventRef.current({ type: 'ready' });
      },
      (e) => setHint(`image load failed: ${String(e)}`)
    );
    return () => {
      alive = false;
    };
  }, []);

  // A new snapshot (opponent moved, move accepted or rejected) clears any half-made choice.
  useEffect(() => {
    setPreselected((p) => (p.length > 0 ? [] : p));
    setCovered((c) => (c.length > 0 ? [] : c));
    setHint('');
  }, [snapshot]);

  /** Where each table card rests, and where a card the player just dropped would like to land. */
  const slotsRef = useRef<Slots>({});
  const idealsRef = useRef<Record<string, Pt>>({});
  const slotSize = useRef({ w: 0, h: 0 });
  const [slotVersion, setSlotVersion] = useState(0);

  const layout = useMemo(() => {
    if (!snapshot || size.w === 0) return null;
    if (slotSize.current.w !== size.w || slotSize.current.h !== size.h) {
      slotSize.current = size; // a different screen size: arrange the table afresh
      slotsRef.current = {};
    }
    const l = computeLayout(
      {
        hand: snapshot.hand.map((c) => c.id),
        table: snapshot.table,
        opponentHandCount: snapshot.opponentHandCount,
        deckCount: snapshot.deckCount,
        captured: snapshot.captured,
        slots: slotsRef.current,
        ideals: idealsRef.current,
      },
      size.w,
      size.h,
      PixelRatio.get()
    );
    slotsRef.current = l.slots; // computing it again with these gives the same layout
    return l;
    // slotVersion: the player moved a table card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, size, slotVersion]);

  // Landing spots asked for have been used (or the move was refused): forget them.
  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.seq === 0) idealsRef.current = {};
    const stale = new Set(snapshot.hand.map((c) => c.id));
    for (const id of Object.keys(idealsRef.current)) {
      if (stale.has(id) || snapshot.table.includes(id)) {
        delete idealsRef.current[id];
      }
    }
  }, [snapshot]);

  const store = useMemo(() => createSpriteStore(), []);
  const choreo = useMemo(
    () =>
      createChoreographer(store, {
        onBanner: (text, by) => setBanner((b) => ({ text, by, id: b.id + 1 })),
        onPoints: (side, points) => {
          setFlight((f) => ({ id: f.id + 1, side, points }));
          setShown((s) => ({
            ...s,
            scores: { ...s.scores, [side]: s.scores[side] + points },
          }));
        },
        onTally: setTally,
        onBusy: setBusy,
        onHighlight: setTaking,
        onDone: (doneSeq) => {
          if (doneSeq !== null) {
            const now = totals.current.get(doneSeq);
            if (now) setShown(now);
            for (const seq of totals.current.keys())
              if (seq <= doneSeq) totals.current.delete(seq);
            onGameEventRef.current({ type: 'animationsDone', seq: doneSeq });
          }
        },
        held: () => (drag.current?.moved ? drag.current.id : null),
      }),
    [store]
  );
  useEffect(
    () => () => {
      choreo.dispose();
      store.dispose();
    },
    [choreo, store]
  );

  const mine = snapshot?.turn === 'me';

  /** Send a dragged card back to its place in the hand. */
  const snapBack = useCallback(
    (id: string) => {
      if (!layout || !snapshot) return;
      const target = targetsFromLayout(layout, dimmedOf(snapshot, [])).find(
        (t) => t.id === id
      );
      if (!target) return;
      void store.run({ id, x: target.x, y: target.y, ms: SNAP_BACK_MS });
      store.get(id).scale.value = withTiming(1, { duration: 150 });
    },
    [layout, snapshot, store]
  );

  // A new snapshot: plan its animation from its events and queue it.
  const last = useRef<Snapshot | null>(null);
  /** The scores when this round was dealt, if we saw it. */
  const roundStart = useRef<Snapshot['scores'] | undefined>(undefined);
  useEffect(() => {
    if (!snapshot || !images || !layout) return;
    const targets = targetsFromLayout(layout, dimmedOf(snapshot, []));
    const prev = last.current;
    last.current = snapshot;
    const deals = snapshot.events.some((e) => e.type === 'deal');

    totals.current.set(snapshot.seq, {
      scores: snapshot.scores,
      captured: snapshot.captured,
    });
    if (deals && (snapshot.seq === 0 || snapshot.round !== prev?.round))
      roundStart.current = snapshot.scores;

    if (snapshot.seq === 0 && snapshot !== prev && deals) {
      setShown({ scores: NONE, captured: NONE });
      choreo.reset(); // a new game: start from an empty table and deal
    } else if (!prev) {
      if (__DEV__) console.log(`[cards] placed at seq ${snapshot.seq}: opened`);
      choreo.snap(targets, snapshot.seq);
      setOpened((n) => n + 1);
      return;
    } else if (__DEV__ && snapshot.seq > prev.seq + 1) {
      console.log(`[cards] missed updates: ${prev.seq} -> ${snapshot.seq}`);
    }

    const events = snapshot === prev ? [] : snapshot.events;
    const drop = events.find((e) => e.type === 'drop');
    const phases = planChoreography({
      events,
      prev: choreo.expected,
      next: targets,
      geo: {
        ...layout.geometry,
        table:
          (drop?.type === 'drop' && idealsRef.current[drop.card]) ||
          layout.geometry.table,
      },
      ...(prev
        ? {
            captured: prev.captured,
            scores: {
              before: prev.scores,
              after: snapshot.scores,
              ...(roundStart.current ? { roundStart: roundStart.current } : {}),
            },
          }
        : {}),
      animate: true,
    });

    // The move we sent was refused (the snapshot still has the card): put it back.
    const sent = restoreAfter.current;
    restoreAfter.current = null;
    const home =
      sent && snapshot.hand.some((c) => c.id === sent)
        ? targets.find((t) => t.id === sent)
        : undefined;
    if (home) {
      phases.unshift({
        ops: [{ id: home.id, x: home.x, y: home.y, ms: SNAP_BACK_MS }],
        ms: SNAP_BACK_MS,
      });
    }
    choreo.play(phases, targets, snapshot.seq);
    // Only for a new snapshot or size: layout also changes when a table card is moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, size, images, choreo]);

  // Marking or unmarking a table card dims or restores it: a plain settle with no events.
  useEffect(() => {
    if (!snapshot || !images || !layout) return;
    // A card we just played is waiting for the server's answer. Leave it where it was dropped:
    // settling now would send it back to the hand, and it would then animate from there.
    if (restoreAfter.current) return;
    const targets = targetsFromLayout(layout, dimmedOf(snapshot, preselected));
    const phases = planChoreography({
      events: [],
      prev: choreo.expected,
      next: targets,
      geo: layout.geometry,
      animate: true,
    });
    if (phases.length > 0) choreo.play(phases, targets, null);
    // Only when the marking changes or the player moved a table card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselected, slotVersion]);

  // Draw order: live sprites by layer, the dragged card on top, then sprites that are leaving,
  // last of all the card that takes the others, so it is seen landing on them.
  const order = useMemo(() => {
    if (!layout) return [];
    const live = targetsFromLayout(layout).map((t) => t.id);
    const liveSet = new Set(live);
    const ordered = dragId
      ? [...live.filter((id) => id !== dragId), dragId]
      : live;
    const capture = snapshot?.events.find((e) => e.type === 'capture');
    const taker = capture?.type === 'capture' ? capture.card : null;
    const leaving = store.sprites
      .map((sp) => sp.id)
      .filter((id) => !liveSet.has(id) && id !== taker);
    return [
      ...ordered,
      ...leaving,
      ...(taker && !liveSet.has(taker) ? [taker] : []),
    ];
  }, [layout, store, dragId, snapshot]);

  // ---- touch: drag a hand card into the playing area, tap table cards to mark them ----
  // The rules of the gesture live in touchLogic.ts; this only applies its results.

  const onTouchStart = (x: number, y: number) => {
    drag.current = null;
    tapped.current = null;
    if (!snapshot || !layout) return;
    const r = touchStart({ snapshot, layout, busy }, x, y);
    if (r.kind === 'drag') drag.current = r.drag;
    else if (r.kind === 'tap') tapped.current = { id: r.id };
    else if (r.kind === 'hint') setHint(r.text);
  };

  const onTouchMove = (x: number, y: number) => {
    const d = drag.current;
    if (!d || !layout) return;
    const r = touchMove(layout, d, x, y);
    drag.current = r.drag;
    if (r.started) {
      setDragId(d.id);
      setHint('');
      store.get(d.id).scale.value = withTiming(
        d.zone === 'table' ? 1.06 : 1.12,
        {
          duration: 100,
        }
      );
    }
    if (!r.centre) return;
    const sprite = store.get(d.id);
    sprite.x.value = r.centre.x;
    sprite.y.value = r.centre.y;
    const key = r.covered.join(',');
    if (key !== coveredKey.current) {
      coveredKey.current = key;
      setCovered(r.covered);
    }
  };

  const onTouchEnd = (x: number, y: number) => {
    const press = { drag: drag.current, tap: tapped.current };
    drag.current = null;
    tapped.current = null;
    if (!snapshot || !layout) return;
    const wasDragging = press.drag?.moved === true;
    if (wasDragging) {
      setDragId(null);
      setCovered([]);
      coveredKey.current = '';
    }
    const r = touchEnd(
      { snapshot, layout, busy, preselected, mine: !!mine },
      press,
      x,
      y
    );
    switch (r.kind) {
      case 'play':
        restoreAfter.current = r.cardId;
        idealsRef.current[r.cardId] = r.at; // it lands in free space near where it was dropped
        store.get(r.cardId).scale.value = withTiming(1, { duration: 150 });
        setPreselected([]);
        onGameEvent({ type: 'play', ...r.move });
        break;
      case 'moveTable':
        slotsRef.current = moveSlot(
          slotsRef.current,
          r.id,
          r.to,
          layout.area,
          layout.artW,
          layout.artH
        );
        store.get(r.id).scale.value = withTiming(1, { duration: 120 });
        setSlotVersion((v) => v + 1);
        break;
      case 'snapBack':
        snapBack(r.cardId);
        if (r.hint) setHint(r.hint);
        break;
      case 'hint':
        setHint(r.text);
        break;
      case 'toggle':
        setPreselected((p) =>
          p.includes(r.id) ? p.filter((i) => i !== r.id) : [...p, r.id]
        );
        break;
      case 'clearMarks':
        setPreselected([]);
        break;
    }
  };

  const over = snapshot && snapshot.phase !== 'playing';
  const soploCards = mine && !busy && snapshot ? snapshot.soplo : [];
  const outline = (id: string, color: string) => {
    const p = layout?.table.find((t) => t.id === id);
    return p ? (
      <RoundedRect
        key={`${color}-${id}`}
        x={p.art.x - 2}
        y={p.art.y - 2}
        width={p.art.w + 4}
        height={p.art.h + 4}
        r={4}
        color={color}
        style="stroke"
        strokeWidth={3}
      />
    ) : null;
  };

  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.hud}>
        <Text style={styles.meta} numberOfLines={1}>
          Round {snapshot?.round ?? 1} ·{' '}
          {snapshot?.dealer === 'me' ? 'You deal' : 'Opponent deals'} · Deck{' '}
          {snapshot?.deckCount ?? 0}
        </Text>
        <Text style={styles.status} numberOfLines={1}>
          {!snapshot || !images
            ? 'Loading…'
            : over
              ? 'Round finished'
              : `${mine ? 'Your turn' : 'Opponent is thinking…'}${
                  snapshot.rondaCalled?.opp ? ' · Opponent has a ronda' : ''
                }`}
        </Text>
        <Text style={styles.events} numberOfLines={2}>
          {hint || (snapshot ? describe(snapshot.events) : '')}
        </Text>
      </View>
      <ScoreBadge
        key={`opp${opened}`}
        name="Opponent"
        score={shown.scores.opp}
        color="#ff8a5c"
        style={styles.theirs}
        onLayout={measure('opp')}
      />
      <View
        style={styles.canvasBox}
        onLayout={(e) => {
          measure('table')(e);
          setSize({
            w: e.nativeEvent.layout.width,
            h: e.nativeEvent.layout.height,
          });
        }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) =>
          onTouchStart(e.nativeEvent.locationX, e.nativeEvent.locationY)
        }
        onResponderMove={(e) =>
          onTouchMove(e.nativeEvent.locationX, e.nativeEvent.locationY)
        }
        onResponderRelease={(e) =>
          onTouchEnd(e.nativeEvent.locationX, e.nativeEvent.locationY)
        }
        onResponderTerminate={() => {
          const d = drag.current;
          drag.current = null;
          tapped.current = null;
          if (d?.moved) {
            setDragId(null);
            setCovered([]);
            snapBack(d.id);
          }
        }}
      >
        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
          <RoundedRect
            x={0}
            y={0}
            width={size.w}
            height={size.h}
            r={12}
            color="#1f7a3a"
          />
          {layout &&
            images &&
            order.map((id) => {
              const sprite = store.get(id);
              const face = images[sprite.asset];
              const back = images.card_back;
              return face && back ? (
                <SpriteView
                  key={id}
                  sprite={sprite}
                  face={face}
                  back={back}
                  side={layout.side}
                />
              ) : null;
            })}
          {soploCards.map((id) => outline(id, '#ff9f1c'))}
          {covered.map((id) => outline(id, '#ffd54a'))}
          {layout &&
            taking.map((id) => (
              <SpriteOutline
                key={`taking-${id}`}
                sprite={store.get(id)}
                w={layout.artW}
                h={layout.artH}
                color="#ffd54a"
              />
            ))}
        </Canvas>
        {layout &&
          (['opp', 'me'] as const).map((side) =>
            // no pile, no number: a new round clears them before it is dealt
            shown.captured[side] > 0 &&
            layout.piles.some((p) => p.id === `pile${side}`) ? (
              <View
                key={side}
                pointerEvents="none"
                style={[
                  styles.count,
                  {
                    left: layout.geometry.pile[side].x - COUNT / 2,
                    top: layout.geometry.pile[side].y - COUNT / 2,
                  },
                ]}
              >
                <Text style={styles.countText}>{shown.captured[side]}</Text>
              </View>
            ) : null
          )}
        <Banner text={banner.text} id={banner.id} by={banner.by} />
        {tally && <RoundTally tally={tally} />}
      </View>
      {/* A fixed-height row, so a button appearing never resizes the table. */}
      <View style={styles.bottom} onLayout={measure('bottom')}>
        <ScoreBadge
          key={`me${opened}`}
          name="You"
          score={shown.scores.me}
          color="#5ad17a"
          style={styles.mine}
        />
        {mine && !busy && snapshot?.ronda && (
          <Pressable
            style={styles.ronda}
            onPress={() => onGameEvent({ type: 'ronda' })}
          >
            <Text style={styles.soploText}>Ronda! +2</Text>
          </Pressable>
        )}
        {soploCards.length > 0 && (
          <Pressable
            style={styles.soplo}
            onPress={() => onGameEvent({ type: 'soplo' })}
          >
            <Text style={styles.soploText}>
              Soplo! Take {soploCards.length}
            </Text>
          </Pressable>
        )}
      </View>
      {frames.table && frames.opp && frames.bottom && (
        <FlyingPoints
          id={flight.id}
          points={flight.points}
          from={{
            x: frames.table.x + frames.table.width / 2,
            y:
              frames.table.y +
              frames.table.height * (flight.side === 'opp' ? 0.32 : 0.68),
          }}
          to={{
            x: frames.table.x + frames.table.width - 40,
            y: middle(flight.side === 'opp' ? frames.opp : frames.bottom),
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch', flex: 1 },
  hud: { paddingHorizontal: 16, paddingBottom: 8 },
  meta: { color: '#555' },
  status: { marginTop: 4, fontWeight: '600' },
  // Room for two lines, so a longer text does not resize the table.
  events: { color: '#555', lineHeight: 18, minHeight: 36, marginTop: 2 },
  theirs: { marginHorizontal: 12, marginBottom: 6 },
  mine: { flex: 1 },
  bottom: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 12,
  },
  count: {
    position: 'absolute',
    width: COUNT,
    height: COUNT,
    borderRadius: COUNT / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(22,32,42,0.9)',
  },
  countText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  ronda: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#6fd1ff',
  },
  soplo: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#ff9f1c',
  },
  soploText: { fontWeight: '700', color: '#222' },
  canvasBox: { flex: 1, marginHorizontal: 12, marginBottom: 6 },
});
