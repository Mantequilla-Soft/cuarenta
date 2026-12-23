// Copies the live database into <db folder>/backups and keeps the newest 14.
//   node --env-file=.env --import tsx tools/backup.ts
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEEP = 14;
const source = process.env.CUARENTA_DB ?? './data/cuarenta.db';
const dir = join(dirname(source), 'backups');
const target = join(
  dir,
  `cuarenta-${new Date().toISOString().slice(0, 10)}.db`
);
const partial = `${target}.partial`;

mkdirSync(dir, { recursive: true, mode: 0o700 });
rmSync(partial, { force: true });

const db = new DatabaseSync(source, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');
db.prepare('VACUUM INTO ?').run(partial);
db.close();

const copy = new DatabaseSync(partial, { readOnly: true });
const row = copy.prepare('PRAGMA integrity_check').get();
const check = row?.integrity_check;
copy.close();
if (check !== 'ok') throw new Error(`backup failed its check: ${check}`);

chmodSync(partial, 0o600);
renameSync(partial, target);

const old = readdirSync(dir)
  .filter((f) => /^cuarenta-\d{4}-\d{2}-\d{2}\.db$/.test(f))
  .sort()
  .slice(0, -KEEP);
for (const f of old) rmSync(join(dir, f));
console.log(`${new Date().toISOString()} backed up to ${target}`);
