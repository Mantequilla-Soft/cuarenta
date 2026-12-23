/**
 * A command-line client for trying the server by hand.
 *
 *   yarn client new alice bob              start a game (dev mode only)
 *   yarn client list alice                 alice's games
 *   yarn client show alice <id>            the game as alice sees it
 *   yarn client play alice <id> clubs_7 hearts_3 spades_4    play a card, taking those
 *   yarn client soplo alice <id>           claim a soplo
 *   yarn client bot bob [<id>]             play bob's turns automatically
 *   yarn client token alice                print a token, for curl
 *
 * Options: --url http://127.0.0.1:3000, and --key-env VAR to sign in with the posting key held in
 * that environment variable (a real Hive account) instead of the public test key.
 */
import { devPrivateKey } from '../src/dev';
import { privateKeyFromWif, signMessage } from '../src/hive';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};
const BASE = (opt('url') ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const KEY_ENV = opt('key-env');

type Json = Record<string, any>;

async function call(
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; json: Json }> {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const tokens = new Map<string, string>();

/** The app's login: challenge, sign, verify. */
async function login(user: string): Promise<string> {
  const cached = tokens.get(user);
  if (cached) return cached;
  let key: Uint8Array;
  if (KEY_ENV) {
    const wif = process.env[KEY_ENV];
    if (!wif) throw new Error(`${KEY_ENV} is not set`);
    key = privateKeyFromWif(wif);
  } else {
    key = devPrivateKey(user);
  }
  const c = await call('POST', '/auth/challenge', undefined, {
    username: user,
  });
  if (c.status !== 200)
    throw new Error(`challenge failed: ${JSON.stringify(c.json)}`);
  const challenge = c.json.challenge as string;
  const v = await call('POST', '/auth/verify', undefined, {
    username: user,
    challenge,
    signature: signMessage(challenge, key),
  });
  if (v.status !== 200)
    throw new Error(`login failed: ${JSON.stringify(v.json)}`);
  tokens.set(user, v.json.token);
  return v.json.token as string;
}

const names = (ids: string[]) =>
  ids.map((id) => id.replace('_', ' ')).join(', ') || '-';

function describeGame(g: Json): string {
  const s = g.snapshot;
  const lines = [
    `game ${g.id}: you vs ${g.opponent}  [${g.status}${g.winner ? `, ${g.winner === 'me' ? 'you won' : 'they won'} by ${g.endReason}` : ''}]`,
    `round ${s.round} (${s.dealer === 'me' ? 'you deal' : 'they deal'})  score: you ${s.scores.me} - ${s.scores.opp} them  deck ${s.deckCount}  taken: you ${s.captured.me}, them ${s.captured.opp}`,
    `table: ${names(s.table)}`,
    `your hand: ${names(s.hand.map((c: Json) => c.id))}   (they hold ${s.opponentHandCount})`,
  ];
  if (g.status === 'active') {
    lines.push(g.yourTurn ? '>> YOUR TURN' : '   waiting for them');
    if (s.soplo.length) lines.push(`   soplo available: ${names(s.soplo)}`);
    if (s.ronda) lines.push('   ronda available: announce it before playing');
    if (g.deadline)
      lines.push(`   move due by ${new Date(g.deadline).toISOString()}`);
  }
  return lines.join('\n');
}

/** Bigger captures first; claims any soplo. Works from nothing but the player's own snapshot. */
function choose(snap: Json): Json {
  if (snap.soplo.length > 0) return { soplo: true };
  if (snap.ronda) return { ronda: true };
  let best: Json = {};
  let size = -1;
  for (const c of snap.hand) {
    for (const m of c.moves) {
      const n = m.take?.length ?? 0;
      if (n > size) {
        size = n;
        best = { card: c.id, ...(m.take ? { take: m.take } : {}) };
      }
    }
  }
  return best;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function show(user: string, id: string) {
  const r = await call('GET', `/games/${id}`, await login(user));
  if (r.status !== 200)
    return console.log(`${r.status} ${JSON.stringify(r.json)}`);
  console.log(describeGame(r.json));
}

async function bot(user: string, only?: string) {
  console.log(
    `bot ${user} playing${only ? ` game ${only}` : ' every game it is in'}. Ctrl-C to stop.`
  );
  for (;;) {
    const token = await login(user);
    const list = (await call('GET', '/games', token)).json.games as Json[];
    const mine = list.filter(
      (g) => g.status === 'active' && g.yourTurn && (!only || g.id === only)
    );
    for (const g of mine) {
      const snap = g.snapshot;
      const action = choose(snap);
      const r = await call('POST', `/games/${g.id}/actions`, token, action);
      const what =
        'soplo' in action
          ? 'claimed a soplo'
          : 'ronda' in action
            ? 'announced a ronda'
            : `played ${action.card}${action.take ? ` taking ${names(action.take)}` : ''}`;
      console.log(
        `${user} ${what} -> ${r.status}${r.status === 200 ? '' : ' ' + JSON.stringify(r.json)}`
      );
    }
    if (only) {
      const g = list.find((x) => x.id === only);
      if (g?.status === 'finished') return console.log(describeGame(g));
    }
    await sleep(mine.length > 0 ? 100 : 1000);
  }
}

async function main() {
  const [cmd, a, b, ...rest] = args;
  switch (cmd) {
    case 'new': {
      if (!a || !b) throw new Error('usage: new <accountA> <accountB>');
      const r = await call('POST', '/dev/games', undefined, { a, b });
      if (r.status !== 200)
        throw new Error(
          `${r.status} ${JSON.stringify(r.json)} (is the server in dev mode?)`
        );
      console.log(`created game ${r.json.id}`);
      break;
    }
    case 'token':
      if (!a) throw new Error('usage: token <account>');
      console.log(await login(a));
      break;
    case 'list': {
      if (!a) throw new Error('usage: list <account>');
      const r = await call('GET', '/games', await login(a));
      for (const g of r.json.games as Json[]) {
        console.log(
          `${g.id}  vs ${g.opponent}  ${g.status}${g.yourTurn ? '  << your turn' : ''}  ${g.snapshot.scores.me}-${g.snapshot.scores.opp}`
        );
      }
      if ((r.json.games as Json[]).length === 0) console.log('(no games)');
      break;
    }
    case 'show':
      if (!a || !b) throw new Error('usage: show <account> <gameId>');
      await show(a, b);
      break;
    case 'play': {
      const [card, ...take] = rest;
      if (!a || !b || !card)
        throw new Error('usage: play <account> <gameId> <card> [takeCard...]');
      const r = await call('POST', `/games/${b}/actions`, await login(a), {
        card,
        ...(take.length ? { take } : {}),
      });
      console.log(
        r.status === 200
          ? describeGame(r.json)
          : `${r.status} ${JSON.stringify(r.json)}`
      );
      break;
    }
    case 'ronda': {
      if (!a || !b) throw new Error('usage: ronda <account> <gameId>');
      const r = await call('POST', `/games/${b}/actions`, await login(a), {
        ronda: true,
      });
      console.log(
        r.status === 200
          ? describeGame(r.json)
          : `${r.status} ${JSON.stringify(r.json)}`
      );
      break;
    }
    case 'soplo': {
      if (!a || !b) throw new Error('usage: soplo <account> <gameId>');
      const r = await call('POST', `/games/${b}/actions`, await login(a), {
        soplo: true,
      });
      console.log(
        r.status === 200
          ? describeGame(r.json)
          : `${r.status} ${JSON.stringify(r.json)}`
      );
      break;
    }
    case 'lobby': {
      if (!a) throw new Error('usage: lobby <account>');
      console.log(
        JSON.stringify(
          (await call('GET', '/lobby', await login(a))).json,
          null,
          2
        )
      );
      break;
    }
    case 'seek': // random matchmaking
    case 'cancel-seek': {
      if (!a) throw new Error(`usage: ${cmd} <account>`);
      const path = cmd === 'seek' ? '/lobby/seek' : '/lobby/seek/cancel';
      const r = await call('POST', path, await login(a));
      console.log(
        r.status,
        JSON.stringify(
          r.json.game ? { status: r.json.status, game: r.json.game.id } : r.json
        )
      );
      break;
    }
    case 'challenge': {
      if (!a || !b) throw new Error('usage: challenge <account> <friend>');
      const r = await call('POST', '/lobby/challenges', await login(a), {
        to: b,
      });
      console.log(
        r.status,
        JSON.stringify(
          r.json.game ? { status: r.json.status, game: r.json.game.id } : r.json
        )
      );
      break;
    }
    case 'accept':
    case 'decline': {
      if (!a || !b) throw new Error(`usage: ${cmd} <account> <challengeId>`);
      const r = await call(
        'POST',
        `/lobby/challenges/${b}/${cmd}`,
        await login(a)
      );
      console.log(
        r.status,
        JSON.stringify(r.json.game ? { game: r.json.game.id } : r.json)
      );
      break;
    }
    case 'code': {
      if (!a) throw new Error('usage: code <account>');
      const r = await call('POST', '/lobby/codes', await login(a));
      console.log(r.status, JSON.stringify(r.json));
      break;
    }
    case 'join': {
      if (!a || !b) throw new Error('usage: join <account> <code>');
      const r = await call('POST', '/lobby/codes/join', await login(a), {
        code: b,
      });
      console.log(
        r.status,
        JSON.stringify(r.json.game ? { game: r.json.game.id } : r.json)
      );
      break;
    }
    case 'bot':
      if (!a) throw new Error('usage: bot <account> [gameId]');
      await bot(a, b);
      break;
    default:
      console.log(
        `commands: new, list, show, play, soplo, ronda, bot, token, lobby, seek, cancel-seek, challenge, accept, decline, code, join  (see the top of server/tools/client.ts)`
      );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
