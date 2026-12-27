/**
 * @typedef {Object} AssetEntry
 * @property {string} originalPath       - The current path as stored in the document.
 * @property {string} proposedPath       - Where the file will live after consolidation.
 * @property {'image'|'audio'|'video'|'unknown'} type
 * @property {string} documentName
 * @property {'scene'|'actor'|'item'|'journal'|'playlist'|'macro'|'table'|'compendium'} documentType
 * @property {string|null} documentSubType
 * @property {string} documentId
 * @property {boolean} isExternal
 * @property {boolean} isAlreadyInWorld
 * @property {boolean} isWildcard        - True if this entry was resolved from a wildcard path.
 * @property {string|null} wildcardPath  - The original wildcard path (e.g. "modules/.../token/Acid*").
 * @property {boolean} isBroken          - True if the file returned 404 or could not be fetched.
 */

const WORLD_PREFIX = () => `worlds/${game.world.id}/`;
const MY_ASSETS_PREFIX = () => `worlds/${game.world.id}/my-assets/`;

/** @param {string} path @returns {boolean} */
function isExternalUrl(path) {
  return typeof path === 'string' && (path.startsWith('http://') || path.startsWith('https://'));
}

/** @param {string} path @returns {boolean} */
function isAlreadyInWorld(path) {
  return typeof path === 'string' && path.startsWith(WORLD_PREFIX());
}

/**
 * Foundry resolves random token images with globs: "Acid*", "Acid*.webp", "Acid{1,2}.webp".
 * @param {string} path
 * @returns {boolean}
 */
function isWildcardPath(path) {
  return typeof path === 'string' && !isExternalUrl(path) && /[*{]/.test(path);
}

/**
 * Builds the URL a local asset is served from, honouring the server's route prefix.
 * "#" and "?" are legal in filenames but would otherwise end the URL's path.
 * @param {string} path
 * @returns {string}
 */
export function getAssetUrl(path) {
  if (isExternalUrl(path)) return path;
  return foundry.utils.getRoute(path.replace(/#/g, '%23').replace(/\?/g, '%3F'));
}

/**
 * Infers the media type of a file from its extension.
 * @param {string} path
 * @returns {'image'|'audio'|'video'|'unknown'}
 */
export function inferType(path) {
  if (!path) return 'unknown';
  const ext = path.split('.').pop().toLowerCase().split('?')[0];
  if (['png','jpg','jpeg','webp','gif','svg','avif'].includes(ext)) return 'image';
  if (['mp3','ogg','wav','flac','m4a','aac'].includes(ext)) return 'audio';
  if (['mp4','webm','ogv'].includes(ext)) return 'video';
  return 'unknown';
}

/**
 * Sanitizes a filename (without extension) to lowercase kebab-case.
 * Decodes percent-encoding first so "%20" becomes a hyphen, not "%20".
 * @param {string} filename
 * @returns {string}
 */
function sanitizeFilename(filename) {
  let decoded = filename;
  try { decoded = decodeURIComponent(filename); } catch { /* keep as-is if malformed */ }
  const clean = decoded
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  // A name with no Latin letters or digits at all would otherwise become an empty string.
  return clean || 'asset';
}

/**
 * Splits a path into { dir, name, ext }.
 * @param {string} filePath
 * @returns {{ dir: string, name: string, ext: string }}
 */
function splitPath(filePath) {
  const lastSlash = filePath.lastIndexOf('/');
  const dir = lastSlash >= 0 ? filePath.slice(0, lastSlash + 1) : '';
  const base = filePath.slice(lastSlash + 1);
  const dotIndex = base.lastIndexOf('.');
  if (dotIndex <= 0) return { dir, name: base, ext: '' };
  return { dir, name: base.slice(0, dotIndex), ext: base.slice(dotIndex) };
}

/**
 * Builds the proposed destination path inside my-assets/, sanitizing only the filename.
 * @param {string} originalPath
 * @returns {string}
 */
function buildProposedPath(originalPath) {
  if (isExternalUrl(originalPath)) {
    try {
      const url = new URL(originalPath);
      const { dir, name, ext } = splitPath(url.pathname.replace(/^\//, ''));
      return MY_ASSETS_PREFIX() + 'external/' + dir + sanitizeFilename(name) + ext.toLowerCase();
    } catch {
      return MY_ASSETS_PREFIX() + 'external/' + sanitizeFilename(originalPath);
    }
  }
  let decoded = originalPath;
  try { decoded = decodeURIComponent(originalPath); } catch { /* keep as-is if malformed */ }
  decoded = decoded.replace(/^\/+/, '');
  const { dir, name, ext } = splitPath(decoded);
  return MY_ASSETS_PREFIX() + dir + sanitizeFilename(name) + ext.toLowerCase();
}

/**
 * Destination of a file matched by a wildcard. The filename is kept untouched, so the
 * same glob still matches the same files once it points inside my-assets/.
 * @param {string} filePath - A concrete file, or the wildcard path itself.
 * @returns {string}
 */
export function buildProposedWildcardPath(filePath) {
  let decoded = filePath;
  try { decoded = decodeURIComponent(filePath); } catch { /* keep as-is if malformed */ }
  return MY_ASSETS_PREFIX() + decoded;
}

/**
 * Resolves a wildcard path to the list of real files it matches.
 * Returns an empty array if the directory cannot be browsed (permissions, missing folder).
 * @param {string} wildcardPath - e.g. "modules/dh/token/Acid-Burrower*"
 * @returns {Promise<string[]>} - Array of resolved file paths.
 */
async function resolveWildcard(wildcardPath) {
  try {
    const FilePickerClass = foundry.applications.apps.FilePicker.implementation;
    const result = await FilePickerClass.browse('data', wildcardPath, { wildcard: true });
    return result.files ?? [];
  } catch (err) {
    console.warn(`Pack My World | Could not resolve wildcard "${wildcardPath}": ${err.message}`);
    return [];
  }
}

/**
 * Checks if a single asset URL is reachable.
 * Returns true if the file is broken (404 or network error).
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function checkIsBroken(path) {
  try {
    const res = await fetch(getAssetUrl(path), { method: 'HEAD' });
    return !res.ok;
  } catch {
    return true;
  }
}

/**
 * Checks all entries for broken links in parallel (capped at `concurrency` simultaneous requests).
 * Mutates each entry's `isBroken` field in place.
 * Wildcard entries with unresolved paths are skipped (marked false).
 * @param {AssetEntry[]} entries
 * @param {number} [concurrency=20]
 * @returns {Promise<void>}
 */
export async function checkBrokenLinks(entries, concurrency = 20) {
  const toCheck = entries.filter(e => !e.isAlreadyInWorld && !(e.isWildcard && e.wildcardPath === e.originalPath));

  const queue = toCheck.slice();
  async function worker() {
    while (queue.length) {
      const entry = queue.shift();
      entry.isBroken = await checkIsBroken(entry.originalPath);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, toCheck.length) }, worker);
  await Promise.all(workers);
}

/**
 * Creates a regular AssetEntry for a concrete file path.
 * @param {string} path
 * @param {string} documentName
 * @param {AssetEntry['documentType']} documentType
 * @param {string} documentId
 * @param {string|null} [documentSubType]
 * @returns {AssetEntry|null}
 */
function makeEntry(path, documentName, documentType, documentId, documentSubType = null) {
  if (!path || typeof path !== 'string' || path.trim() === '') return null;
  if (path.startsWith('icons/') || path.startsWith('ui/')) return null;
  // Virtual textures ("#name") and embedded data are not files.
  if (path.startsWith('#') || path.startsWith('data:')) return null;

  return {
    originalPath: path,
    proposedPath: buildProposedPath(path),
    type: inferType(path),
    documentName,
    documentType,
    documentSubType,
    documentId,
    isExternal: isExternalUrl(path),
    isAlreadyInWorld: isAlreadyInWorld(path),
    isWildcard: false,
    wildcardPath: null,
    isBroken: false
  };
}

/**
 * Creates a wildcard-resolved AssetEntry for a single real file found under a wildcard.
 * @param {string} resolvedFile   - The concrete file path returned by FilePicker.browse.
 * @param {string} wildcardPath   - The original wildcard path (contains a glob).
 * @param {string} documentName
 * @param {AssetEntry['documentType']} documentType
 * @param {string} documentId
 * @param {string|null} [documentSubType]
 * @returns {AssetEntry}
 */
function makeWildcardEntry(resolvedFile, wildcardPath, documentName, documentType, documentId, documentSubType = null) {
  return {
    originalPath: resolvedFile,
    proposedPath: buildProposedWildcardPath(resolvedFile),
    type: inferType(resolvedFile),
    documentName,
    documentType,
    documentSubType,
    documentId,
    isExternal: false,
    isAlreadyInWorld: isAlreadyInWorld(resolvedFile),
    isWildcard: true,
    wildcardPath,
    isBroken: false
  };
}

/** Matches the src attribute of the media tags a journal page can embed. */
const HTML_SRC_PATTERN = /(<(?:img|video|audio|source)\b[^>]*?\ssrc=)(["'])(.*?)\2/gi;

/** @param {string} html @returns {string[]} */
function extractSrcsFromHtml(html) {
  if (!html) return [];
  return [...html.matchAll(HTML_SRC_PATTERN)].map(m => m[3]);
}

/**
 * Rewrites the src attributes that match a key of pathMap, leaving all other text alone.
 * @param {string} html
 * @param {Map<string, string>} pathMap
 * @returns {string}
 */
export function replaceSrcsInHtml(html, pathMap) {
  return html.replace(HTML_SRC_PATTERN, (match, before, quote, src) =>
    pathMap.has(src) ? `${before}${quote}${pathMap.get(src)}${quote}` : match);
}

/**
 * Two different files can end up with the same sanitized name ("Orc 1.png", "orc_1.png").
 * Gives each source file its own destination so one copy never overwrites another.
 * @param {AssetEntry[]} entries
 */
function resolveDestinationConflicts(entries) {
  /** @type {Map<string, string>} */
  const owners = new Map();
  for (const entry of entries) {
    // A wildcard only works if its files keep their names; those cannot collide with each other.
    if (entry.isWildcard) owners.set(entry.proposedPath, entry.originalPath);
  }
  for (const entry of entries) {
    if (entry.isWildcard) continue;
    const { dir, name, ext } = splitPath(entry.proposedPath);
    let candidate = entry.proposedPath;
    for (let n = 2; (owners.get(candidate) ?? entry.originalPath) !== entry.originalPath; n++) {
      candidate = `${dir}${name}-${n}${ext}`;
    }
    owners.set(candidate, entry.originalPath);
    entry.proposedPath = candidate;
  }
}

/**
 * Returns the actor data an unlinked token stores for itself, or null for a linked
 * token and for one whose base actor no longer exists, since it has no usable actor.
 * Reads the source data: the prepared delta also lists items inherited from the base actor,
 * which are already handled with that actor.
 * @param {TokenDocument} token
 * @returns {{ img?: string, items?: object[] }|null}
 */
export function getTokenOverrides(token) {
  if (token.actorLink || !token.actor) return null;
  return token.toObject().delta ?? null;
}

/**
 * Reports every asset path stored in a document. Shared by the world and compendium scans.
 * @param {foundry.abstract.Document} doc
 * @param {string} label
 * @param {function(string, string, string=): void} push - Receives (path, label, sceneSubType).
 */
function collectDocumentAssets(doc, label, push) {
  switch (doc.documentName) {
    case 'Actor':
      push(doc.img, label);
      push(doc.prototypeToken?.texture?.src, `${label} › Token`);
      for (const item of doc.items) push(item.img, `${label} › Item: ${item.name}`);
      break;
    case 'Item':
    case 'Macro':
      push(doc.img, label);
      break;
    case 'Scene':
      // Since V14 the scene's images live in its levels, and every scene has at least one.
      for (const level of doc.levels) {
        const levelLabel = doc.levels.size > 1 ? `${label} › ${level.name}` : label;
        push(level.background?.src, levelLabel, 'background');
        push(level.foreground?.src, `${levelLabel} › Foreground`, 'background');
        push(level.fog?.src, `${levelLabel} › Fog Overlay`, 'background');
      }
      for (const token of doc.tokens) {
        const tokenLabel = `${label} › Token: ${token.name}`;
        push(token.texture?.src, tokenLabel, 'token');
        const overrides = getTokenOverrides(token);
        push(overrides?.img, `${tokenLabel} › Actor`, 'token');
        for (const item of overrides?.items ?? []) {
          push(item.img, `${tokenLabel} › Item: ${item.name}`, 'token');
        }
      }
      for (const tile of doc.tiles) push(tile.texture?.src, `${label} › Tile`, 'tile');
      for (const sound of doc.sounds) push(sound.path, `${label} › Sound`, 'sound');
      break;
    case 'JournalEntry':
      for (const page of doc.pages) {
        push(page.src, `${label} › ${page.name}`);
        for (const src of extractSrcsFromHtml(page.text?.content)) push(src, `${label} › ${page.name} (inline)`);
      }
      break;
    case 'Playlist':
      for (const sound of doc.sounds) push(sound.path, `${label} › ${sound.name}`);
      break;
    case 'RollTable':
      push(doc.img, label);
      for (const result of doc.results) push(result.img, `${label} › ${result.name || result.id}`);
      break;
  }
}

export class AssetScanner {
  /**
   * Scans all world entities and world compendiums for external asset references.
   * Wildcard paths are resolved to the real files they match.
   * @returns {Promise<AssetEntry[]>}
   */
  static async scan() {
    const regularEntries = [];

    const collections = {
      scene: game.scenes,
      actor: game.actors,
      item: game.items,
      journal: game.journal,
      playlist: game.playlists,
      macro: game.macros,
      table: game.tables
    };
    for (const [type, collection] of Object.entries(collections)) {
      for (const doc of collection) {
        collectDocumentAssets(doc, doc.name, (path, label, subType) => {
          const e = makeEntry(path, label, type, doc.id, subType);
          if (e && !e.isAlreadyInWorld) regularEntries.push(e);
        });
      }
    }
    await AssetScanner._scanWorldCompendiums(regularEntries);

    const concrete = regularEntries.filter(e => !isWildcardPath(e.originalPath));
    const wildcardEntries = regularEntries.filter(e => isWildcardPath(e.originalPath));

    const resolved = await AssetScanner._resolveWildcardEntries(wildcardEntries);

    const entries = [...concrete, ...resolved];
    resolveDestinationConflicts(entries);
    return entries;
  }

  /**
   * For each entry whose originalPath is a wildcard, resolves the real files
   * and returns wildcard AssetEntry objects for each match.
   * If no files are found the original entry is kept as-is so the user can see it.
   * @param {AssetEntry[]} wildcardEntries
   * @returns {Promise<AssetEntry[]>}
   */
  static async _resolveWildcardEntries(wildcardEntries) {
    const results = [];
    for (const entry of wildcardEntries) {
      const files = await resolveWildcard(entry.originalPath);
      if (files.length === 0) {
        results.push({ ...entry, isWildcard: true, wildcardPath: entry.originalPath });
      } else {
        for (const file of files) {
          results.push(makeWildcardEntry(
            file,
            entry.originalPath,
            entry.documentName,
            entry.documentType,
            entry.documentId,
            entry.documentSubType
          ));
        }
      }
    }
    return results;
  }

  /**
   * Scans world-owned compendium packs only.
   * @param {AssetEntry[]} entries
   * @returns {Promise<void>}
   */
  static async _scanWorldCompendiums(entries) {
    const worldPacks = game.packs.filter(p => p.metadata.packageType === 'world');
    for (const pack of worldPacks) {
      const packLabel = pack.metadata.label;
      let documents;
      try {
        documents = await pack.getDocuments();
      } catch (err) {
        console.warn(`Pack My World | Could not load compendium "${packLabel}": ${err.message}`);
        continue;
      }
      const push = (path, label) => {
        const e = makeEntry(path, label, 'compendium', pack.collection, packLabel);
        if (e && !e.isAlreadyInWorld) entries.push(e);
      };
      for (const doc of documents) collectDocumentAssets(doc, `[${packLabel}] ${doc.name}`, push);
    }
  }
}
