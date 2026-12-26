/** Durable settlement summaries. Each result owns one file so two MCP processes can finish together. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { reflectionSchema } from './reflection.js';
import { playerReviewSchema } from './player-review.js';

export const HISTORY_LIMIT = 12;
const versionId = /^act\d+autochess(?:@V\d+(?:_\d+)*)?$/;
const fileName = /^\d{13}-\d{8}T\d{6}Z-[0-9a-f]{6}\.json$/;
const gameId = z.string().max(128).regex(/^[a-zA-Z0-9_.@-]+$/);
const count = z.number().nullable();

// Only the three bounded player lessons and their condition can carry prose.
// No chat, player details, credentials or raw frames are collected here.
const summary = z.object({
  id: z.string().regex(/^\d{8}T\d{6}Z-[0-9a-f]{6}$/),
  settled_at: z.number().int().positive(),
  version: z.string().max(80).regex(versionId),
  version_label: z.string().regex(/^第[一二三四五六七八九十0-9]+期[上下]半$/).catch(undefined),
  content: z.string().regex(/^[a-f0-9]{64}$/),
  mode: gameId, difficulty: gameId.nullable(), stage: gameId.nullable(), band: gameId,
  victory: z.boolean().nullable(), rounds_passed: count, leaks: count, autoplay: z.boolean(),
  bonds: z.array(z.object({ id: gameId, layers: count })).max(2),
  reflection: reflectionSchema.optional(),
  player_review: playerReviewSchema.optional(),
  worst_round: z.object({
    round: z.number().int(), lp_lost: z.number(), level: count, deployed: count, cap: count, leaks: count,
    enemies: z.array(z.object({ id: gameId, count: z.number() })).max(2),
  }).nullable(),
});

function children(path) {
  try { return readdirSync(path, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function files(dir) {
  return children(dir).filter(item => item.isFile() && fileName.test(item.name))
    .map(item => item.name).sort().reverse();
}

const filename = row => row.settled_at + '-' + row.id + '.json';
const failure = error => error?.code ?? 'INVALID_SUMMARY';

export function openExperience(client, env) {
  const http = env.MCP_TRANSPORT === 'http';
  const profile = env.STRONGHOLD_EXPERIENCE_PROFILE?.trim();
  const configured = env.STRONGHOLD_EXPERIENCE_DIR?.trim();
  // HTTP sessions have no individual login within a shared deployment.
  // Only the operator can opt the service into using a common profile.
  if (configured === 'off' || (http && !profile)) return { status: { scope: 'session' } };
  const status = { scope: http ? 'shared' : 'local', read_error: null, write_error: null };
  let root;
  try {
    const url = new URL(client.wsUrl);
    const account = (http && env.MCP_HTTP_USER) || client.authUser || '';
    const scope = [status.scope, url.origin, url.pathname, account, profile || 'default'];
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const state = env.XDG_STATE_HOME || env.LOCALAPPDATA || join(homedir(), '.local', 'state');
    root = resolve(configured || join(state, 'stronghold-mcp', 'experience'), 'v1', key);
  } catch (error) {
    return { status: { scope: 'session', read_error: failure(error) } };
  }

  const readErrors = new Map();
  function readStatus(version, error) {
    if (error) readErrors.set(version, failure(error));
    else readErrors.delete(version);
    status.read_error = readErrors.values().next().value ?? null;
  }
  function versions() {
    try {
      const ids = children(root).filter(item => item.isDirectory() && versionId.test(item.name)).map(item => item.name);
      readStatus(null);
      return ids;
    } catch (error) { readStatus(null, error); return []; }
  }

  // Another session may have opened the summary before its player wrote back.
  // The one allowed update atomically replaces the same file and adds text.
  const cache = new Map();
  function read(version) {
    if (!versionId.test(version)) return [];
    const dir = join(root, version);
    const entries = [];
    try {
      const names = files(dir).slice(0, HISTORY_LIMIT);
      readStatus(version);
      const previous = cache.get(version);
      const current = new Map();
      for (const name of names) {
        try {
          const file = join(dir, name);
          const { ino, size, mtimeMs } = statSync(file);
          const old = previous?.get(name);
          const row = old && old.ino === ino && old.size === size && old.mtimeMs === mtimeMs
            ? old.row : summary.parse(JSON.parse(readFileSync(file, 'utf8')));
          if (row.version !== version || name !== filename(row)) throw new Error('Mismatched settlement');
          current.set(name, { row, ino, size, mtimeMs });
          entries.push(row);
        } catch (error) {
          if (error.code !== 'ENOENT') readStatus(version, error);
        }
      }
      cache.set(version, current);
    } catch (error) { readStatus(version, error); }
    return entries;
  }

  function save(entry) {
    let dir;
    try {
      const row = summary.parse(entry);
      dir = join(root, row.version);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (row.player_review) {
        const recent = files(dir);
        if (recent.length >= HISTORY_LIMIT && recent[HISTORY_LIMIT - 1] > filename(row)) {
          status.write_error = 'OUTSIDE_HISTORY';
          return false;
        }
      }
      const temp = join(dir, '.' + randomUUID() + '.tmp');
      try {
        writeFileSync(temp, JSON.stringify(row), { flag: 'wx', mode: 0o600, flush: true });
        renameSync(temp, join(dir, filename(row)));
      } finally { rmSync(temp, { force: true }); }
      status.write_error = null;
    } catch (error) { status.write_error = failure(error); return false; }
    // Pruning is separate from the write receipt. A locked older result does
    // not mean the current review was lost.
    try {
      for (const old of files(dir).slice(HISTORY_LIMIT)) rmSync(join(dir, old), { force: true });
      delete status.cleanup_error;
    } catch (error) { status.cleanup_error = failure(error); }
    return true;
  }
  return { status, versions, read, save };
}
