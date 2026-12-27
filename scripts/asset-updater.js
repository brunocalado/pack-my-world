/**
 * @import { AssetEntry } from './asset-scanner.js'
 */

import { buildProposedWildcardPath, getTokenOverrides, replaceSrcsInHtml } from './asset-scanner.js';

/**
 * Applies new paths to world documents based on a resolved asset map.
 * Isolated from the UI layer for clarity and testability.
 */
export class AssetUpdater {

  // ---------------------------------------------------------------------------
  // Wildcard path helpers
  // ---------------------------------------------------------------------------

  /**
   * Points a wildcard at the directory of a confirmed replacement file, keeping its glob:
   * "modules/dh/token/Acid*" → "worlds/myworld/tokens/Acid*"
   *
   * @param {string} originalWildcard   - e.g. "modules/dh/token/Acid*"
   * @param {string} confirmedPath      - A concrete file under the new directory.
   * @returns {string}
   */
  static buildProposedWildcardFromConfirmed(originalWildcard, confirmedPath) {
    const newDir = confirmedPath.slice(0, confirmedPath.lastIndexOf('/') + 1);
    return newDir + originalWildcard.split('/').pop();
  }

  /**
   * Builds the wildcard path inside my-assets/ for an entry whose files were copied.
   *
   * @param {AssetEntry} entry
   * @returns {string}
   */
  static buildProposedWildcardFromEntry(entry) {
    return buildProposedWildcardPath(entry.wildcardPath);
  }

  // ---------------------------------------------------------------------------
  // Main entry point
  // ---------------------------------------------------------------------------

  /**
   * Applies all resolved path changes to world documents.
   *
   * @param {AssetEntry[]} assets  - Full list from AssetScanner.scan(), annotated with confirmedPath.
   * @param {Map<string, string>} pathMap
   *   Key: original path (or wildcardPath for wildcard entries).
   *   Value: new path to write into the document.
   * @param {function(string, 'success'|'error', string|null): void} onProgress
   * @returns {Promise<{successCount: number, errorCount: number}>}
   */
  static async applyAll(assets, pathMap, onProgress) {
    const docGroups = AssetUpdater._buildDocGroups(assets, pathMap);

    let successCount = 0;
    let errorCount = 0;

    for (const [groupKey, group] of docGroups) {
      try {
        await AssetUpdater._updateDocument(group);
        for (const asset of group.assets) onProgress(asset.originalPath, 'success', null);
        successCount += group.assets.length;
      } catch (err) {
        console.error(`Pack My World | AssetUpdater: failed to update ${groupKey}: ${err.message}`, err);
        for (const asset of group.assets) onProgress(asset.originalPath, 'error', err.message);
        errorCount += group.assets.length;
      }
    }

    return { successCount, errorCount };
  }

  // ---------------------------------------------------------------------------
  // Grouping
  // ---------------------------------------------------------------------------

  /**
   * Groups assets by (documentType, documentId) so each document is updated once.
   * @param {AssetEntry[]} assets
   * @param {Map<string, string>} pathMap
   * @returns {Map<string, { documentType: string, documentId: string, documentSubType: string|null, assets: AssetEntry[], pathMap: Map<string,string> }>}
   */
  static _buildDocGroups(assets, pathMap) {
    const groups = new Map();
    for (const asset of assets) {
      const lookupKey = (asset.isWildcard && asset.wildcardPath) ? asset.wildcardPath : asset.originalPath;
      if (!pathMap.has(lookupKey)) continue;

      const groupKey = `${asset.documentType}::${asset.documentId}`;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          documentType: asset.documentType,
          documentId: asset.documentId,
          documentSubType: asset.documentSubType,
          assets: [],
          pathMap: new Map()
        });
      }
      const g = groups.get(groupKey);
      g.assets.push(asset);
      g.pathMap.set(lookupKey, pathMap.get(lookupKey));
    }
    return groups;
  }

  // ---------------------------------------------------------------------------
  // Dispatch
  // ---------------------------------------------------------------------------

  /**
   * Resolves the group's document, or every document of its compendium, and updates it.
   * @param {{ documentType: string, documentId: string, pathMap: Map<string,string> }} group
   * @returns {Promise<void>}
   */
  static async _updateDocument({ documentType, documentId, pathMap }) {
    if (documentType === 'compendium') {
      const pack = game.packs.get(documentId);
      if (!pack) throw new Error(`Compendium pack not found: ${documentId}`);
      if (pack.locked) throw new Error(`Compendium "${pack.metadata.label}" is locked. Unlock it and try again.`);
      for (const doc of await pack.getDocuments()) await AssetUpdater._updatePaths(doc, pathMap);
      return;
    }

    const collections = {
      scene: game.scenes,
      actor: game.actors,
      item: game.items,
      journal: game.journal,
      playlist: game.playlists,
      macro: game.macros,
      table: game.tables
    };
    const doc = collections[documentType]?.get(documentId);
    if (!doc) throw new Error(`Document not found: ${documentType} ${documentId}`);
    await AssetUpdater._updatePaths(doc, pathMap);
  }

  // ---------------------------------------------------------------------------
  // Path replacement
  // ---------------------------------------------------------------------------

  /**
   * Rewrites every known asset field of a document and its embedded documents.
   * Must cover the same fields as collectDocumentAssets in asset-scanner.js.
   * @param {foundry.abstract.Document} doc
   * @param {Map<string, string>} pathMap
   * @returns {Promise<void>}
   */
  static async _updatePaths(doc, pathMap) {
    /** Returns the update for the given fields, or null when none of them changes. */
    const diff = (target, fields) => {
      const changes = {};
      for (const field of fields) {
        const to = pathMap.get(foundry.utils.getProperty(target, field));
        if (to) changes[field] = to;
      }
      return Object.keys(changes).length ? changes : null;
    };

    const updateSelf = async (fields) => {
      const changes = diff(doc, fields);
      if (changes) await doc.update(changes);
    };

    const updateEmbedded = async (embeddedName, collection, fields) => {
      const updates = [];
      for (const child of collection) {
        const changes = diff(child, fields);
        if (changes) updates.push({ _id: child.id, ...changes });
      }
      if (updates.length) await doc.updateEmbeddedDocuments(embeddedName, updates);
    };

    // Written through the token's actor: in 14.371, a Token update that carries the delta can make
    // the server drop the token's own items.
    const updateTokenOverrides = async () => {
      for (const token of doc.tokens) {
        const overrides = getTokenOverrides(token);
        if (!overrides) continue;
        const changes = diff(overrides, ['img']);
        const items = (overrides.items ?? [])
          .filter(item => pathMap.has(item.img))
          .map(item => ({ _id: item._id, img: pathMap.get(item.img) }));
        if (changes) await token.actor.update(changes);
        if (items.length) await token.actor.updateEmbeddedDocuments('Item', items);
      }
    };

    switch (doc.documentName) {
      case 'Actor':
        await updateSelf(['img', 'prototypeToken.texture.src']);
        await updateEmbedded('Item', doc.items, ['img']);
        break;
      case 'Item':
      case 'Macro':
        await updateSelf(['img']);
        break;
      case 'Scene':
        await updateEmbedded('Level', doc.levels, ['background.src', 'foreground.src', 'fog.src']);
        await updateEmbedded('Token', doc.tokens, ['texture.src']);
        await updateTokenOverrides();
        await updateEmbedded('Tile', doc.tiles, ['texture.src']);
        await updateEmbedded('AmbientSound', doc.sounds, ['path']);
        break;
      case 'JournalEntry': {
        const updates = [];
        for (const page of doc.pages) {
          const changes = diff(page, ['src']) ?? {};
          const content = page.text?.content;
          if (content) {
            const newContent = replaceSrcsInHtml(content, pathMap);
            if (newContent !== content) changes['text.content'] = newContent;
          }
          if (Object.keys(changes).length) updates.push({ _id: page.id, ...changes });
        }
        if (updates.length) await doc.updateEmbeddedDocuments('JournalEntryPage', updates);
        break;
      }
      case 'Playlist':
        await updateEmbedded('PlaylistSound', doc.sounds, ['path']);
        break;
      case 'RollTable':
        await updateSelf(['img']);
        await updateEmbedded('TableResult', doc.results, ['img']);
        break;
    }
  }
}
