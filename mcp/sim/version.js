import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { getBytes } from '../version.js';
import { fetchBundle, SIM_DATA_FILES } from './plugin.js';
import { cacheKeyFor, cachedDir, defaultCacheRoot, loadMaterialized, materialize, materialPathFor } from './store.js';

// Node caches ESM imports by path. Give each content identity its own module graph so two
// HTTP players can use different seasons without overwriting each other's simulation globals.
export async function prepareVersionSim(client, set, localSpec, options) {
  const { index, cs, data } = set;
  const origin = client.httpUrl;
  const cache = {
    cacheRoot: options.cacheRoot ?? defaultCacheRoot(options.env), cacheKey: cacheKeyFor(origin) + '-official', fingerprint: cs,
  };
  let dir = await cachedDir(cache);
  if (!dir) {
    const cookie = await client.ensureAuthCookie();
    const root = localSpec && resolve(dirname(localSpec), '../..');
    const sources = {};
    let bundle;
    if (!root && options.source !== 'crawl') {
      try { bundle = await fetchBundle({ origin, cookie }); }
      catch (error) { if (options.source === 'plugin') throw error; }
    }
    // Use the game's complete served file list, including dynamic imports. The plugin's own
    // /data.js stand-in has different bytes, so use the browser's shim for versioned rooms.
    const files = Object.entries(index.simFiles);
    const worker = async () => {
      while (files.length) {
        const [path, expected] = files.pop();
        if (path !== 'data.js' && !/^(sim|shared)\/(?:[\w.-]+\/)*[\w.-]+\.js$/.test(path) || path.includes('..')) {
          throw new Error('Unexpected simulation path');
        }
        const url = '/' + path;
        const valid = bytes => bytes && createHash('sha256').update(bytes).digest('hex') === expected;
        let bytes = root && path !== 'data.js' ? await readFile(materialPathFor(root, url)).catch(() => null)
          : path !== 'data.js' && typeof bundle?.sources?.[url] === 'string' ? Buffer.from(bundle.sources[url])
            : null;
        if (!valid(bytes)) {
          bytes = await getBytes(origin, url, cookie);
          if (!valid(bytes)) throw new Error(`Engine mismatch at ${path}`);
        }
        sources[url] = bytes.toString('utf8');
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const records = Object.fromEntries(SIM_DATA_FILES.map(name => {
      if (!data[name]) throw new Error(`Missing simulation table ${name}`);
      return [name, data[name]];
    }));
    dir = await materialize({ ...cache, sources, data: records });
  }
  const loaded = await loadMaterialized(dir, { versionSet: set });
  return { ...loaded, via: 'official', cs, fingerprint: cs, version: set.id };
}
