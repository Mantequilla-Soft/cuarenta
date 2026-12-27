import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Authenticator } from './auth';
import { loadConfig } from './config';
import { DevKeys, devRoutes } from './dev';
import { HiveRpcKeys } from './hive';
import { createApi, serve } from './http';
import { LobbyService } from './lobby';
import { SqliteOfferStore } from './offers';
import { GameService } from './service';
import { SqliteStore } from './store';

const stamp = () => new Date().toISOString();
const log = (line: string) => console.log(`${stamp()} ${line}`);

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`Cannot start: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}

if (config.dbPath !== ':memory:')
  mkdirSync(dirname(config.dbPath), { recursive: true });
const store = new SqliteStore(config.dbPath);
const games = new GameService({ store, turnMs: config.turnMs });
const offers = new SqliteOfferStore(config.dbPath);
const lobby = new LobbyService({ games, offers });
const keys = config.dev
  ? new DevKeys()
  : new HiveRpcKeys(config.hiveNodes ? { nodes: config.hiveNodes } : {});
const auth = new Authenticator({ secret: config.jwtSecret, keys });
const api = createApi({
  auth,
  games,
  lobby,
  log,
  ...(config.dev ? { extraRoutes: devRoutes(games) } : {}),
});

const server = serve(api, { trustProxy: config.trustProxy, log });
server.listen(config.port, config.host, () => {
  log(
    `Cuarenta server listening on http://${config.host}:${config.port}  (db: ${config.dbPath})`
  );
  for (const note of config.notes) log(note);
});

// Players who ran out of time forfeit. Checked every minute.
const sweeper = setInterval(() => {
  try {
    const ended = games.sweepTimeouts();
    if (ended > 0) log(`${ended} game(s) ended on time`);
    lobby.sweep();
  } catch (e) {
    log(`timeout sweep failed: ${e instanceof Error ? e.message : e}`);
  }
}, 60_000);
sweeper.unref();

function shutdown(signal: string) {
  log(`${signal}: shutting down`);
  clearInterval(sweeper);
  server.close(() => {
    store.close();
    offers.close();
    process.exit(0);
  });
  // Streams never finish by themselves; everything else has by then.
  setTimeout(() => server.closeAllConnections(), 500).unref();
  setTimeout(() => process.exit(1), 5_000).unref(); // do not hang on open connections
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
