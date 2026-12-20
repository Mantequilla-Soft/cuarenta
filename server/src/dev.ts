import { createHash } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { type KeyResolver, type PostingAuthority, publicKeyOf } from './hive';
import { ok, publicRoute, type Route } from './router';
import { AuthError } from './auth';
import { parseAccount } from './auth';
import type { GameService } from './service';

/**
 * Local testing only. Test accounts have a posting key anyone can compute from the name, so a
 * login proves nothing; that is the point, and why config.ts refuses it anywhere but localhost.
 */
export function devPrivateKey(name: string): Uint8Array {
  let seed = createHash('sha256').update(`cuarenta-dev-key:${name}`).digest();
  // a hash is a valid secp256k1 key unless it is zero or above the curve order: vanishingly rare
  while (!secp256k1.utils.isValidPrivateKey(seed))
    seed = createHash('sha256').update(seed).digest();
  return seed;
}

/** Every well-formed account name exists, and its posting key is `devPrivateKey(name)`. */
export class DevKeys implements KeyResolver {
  async getPostingAuthority(
    username: string
  ): Promise<PostingAuthority | null> {
    return {
      threshold: 1,
      keys: { [publicKeyOf(devPrivateKey(username))]: 1 },
    };
  }
}

/** Extra routes for local testing. Only mounted in dev mode. */
export function devRoutes(games: GameService): Route[] {
  return [
    // Stands in for the lobby, which does not exist yet.
    publicRoute('POST', '/dev/games', ({ req }) => {
      const body = req.body as { a?: unknown; b?: unknown } | undefined;
      if (!body || typeof body !== 'object')
        throw new AuthError('bad_request', 'a JSON object is required');
      const a = parseAccount(body.a);
      const b = parseAccount(body.b);
      const game = games.createGame(a, b);
      return ok({ id: game.id });
    }),
  ];
}
