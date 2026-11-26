// Database backup: npm run backup
// Writes a pg_dump custom-format file (restore with pg_restore) to BACKUP_DIR,
// default ~/procurement-backups. That folder is outside OneDrive on purpose: a sync
// conflict or a OneDrive restore must not touch the only copy of the data.
// Keeps the newest BACKUP_KEEP files (default 30).
//
// Restore into an empty database:
//   pg_restore --no-owner --dbname "<url>" <file>.dump
require('dotenv').config();
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEEP = parseInt(process.env.BACKUP_KEEP || '30', 10);
const DIR = process.env.BACKUP_DIR || path.join(os.homedir(), 'procurement-backups');

function findPgDump() {
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump');
  if (process.platform === 'win32') {
    const root = 'C:\\Program Files\\PostgreSQL';
    if (fs.existsSync(root)) {
      const versions = fs.readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => b - a);
      for (const v of versions) {
        const exe = path.join(root, v, 'bin', 'pg_dump.exe');
        if (fs.existsSync(exe)) return exe;
      }
    }
  }
  return 'pg_dump';
}

// Prisma adds ?schema=public, which pg_dump does not understand.
function pgUrl(url) {
  const u = new URL(url);
  u.searchParams.delete('schema');
  return u.toString();
}

function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  fs.mkdirSync(DIR, { recursive: true });
  const dbName = new URL(url).pathname.replace(/^\//, '') || 'db';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(DIR, `${dbName}-${stamp}.dump`);

  const out = spawnSync(findPgDump(), ['--format=custom', '--no-owner', `--file=${file}`, pgUrl(url)], { stdio: 'inherit' });
  if (out.error || out.status !== 0) {
    console.error('Backup FAILED', out.error ? out.error.message : `(pg_dump exit ${out.status})`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    process.exit(1);
  }
  const size = fs.statSync(file).size;
  if (size === 0) {
    console.error('Backup FAILED: empty file');
    process.exit(1);
  }
  console.log(`Backup written: ${file} (${(size / 1024).toFixed(1)} KB)`);

  const old = fs.readdirSync(DIR)
    .filter((f) => f.startsWith(`${dbName}-`) && f.endsWith('.dump'))
    .sort()
    .reverse()
    .slice(KEEP);
  for (const f of old) fs.unlinkSync(path.join(DIR, f));
  if (old.length) console.log(`Removed ${old.length} old backup(s); keeping ${KEEP}`);
}

main();
