/**
 * Panda JL Studio — Playlist & Independent Media Merge Helper
 * Handles schema alignment, media deduplication by FilePath/Hash,
 * thumbnail path remapping, and playlist-scoped content-aware PlaylistItem deduplication.
 */

import type { Database } from 'sql.js';
import type { IMergeDetails } from './types.ts';
import { queryAll, queryOne, execute, tableExists } from './sqlite.ts';

const PLAYLIST_TABLES = [
  'IndependentMedia',
  'PlaylistItemAccuracy',
  'PlaylistItem',
  'PlaylistItemIndependentMediaMap',
  'PlaylistItemLocationMap',
  'PlaylistItemMarker',
  'PlaylistItemMarkerBibleVerseMap',
  'PlaylistItemMarkerParagraphMap',
] as const;

export interface IMediaMergeResult {
  mediaMap: Map<number, number>;
  mediaFilePathMap: Map<string, string>;
  skippedSecFilePaths: Set<string>;
}

/**
 * Ensures playlist-related tables present in secDb also exist in mainDb
 * so older primary backups can safely absorb playlists from newer backups.
 */
export function ensurePlaylistTables(mainDb: Database, secDb: Database): void {
  for (const tbl of PLAYLIST_TABLES) {
    if (tableExists(secDb, tbl) && !tableExists(mainDb, tbl)) {
      const ddlRow = queryOne<{ sql: string }>(
        secDb,
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=:name LIMIT 1",
        { ':name': tbl }
      );
      if (ddlRow?.sql) {
        execute(mainDb, ddlRow.sql);
      }
    }
  }
}

/**
 * Merges IndependentMedia rows from secDb into mainDb and tracks FilePath remapping.
 */
export function mergeIndependentMedia(mainDb: Database, secDb: Database): IMediaMergeResult {
  const mediaMap = new Map<number, number>();
  const mediaFilePathMap = new Map<string, string>();
  const skippedSecFilePaths = new Set<string>();

  if (!tableExists(secDb, 'IndependentMedia') || !tableExists(mainDb, 'IndependentMedia')) {
    return { mediaMap, mediaFilePathMap, skippedSecFilePaths };
  }

  const secMedias = queryAll<any>(secDb, 'SELECT * FROM IndependentMedia');
  for (const media of secMedias) {
    const filePath = typeof media.FilePath === 'string' && media.FilePath.length > 0
      ? media.FilePath
      : `media_${media.IndependentMediaId}`;
    const hash = typeof media.Hash === 'string' ? media.Hash : '';

    // Match by FilePath first, then by non-empty content Hash
    let dup = queryOne<{ IndependentMediaId: number; FilePath: string }>(
      mainDb,
      'SELECT IndependentMediaId, FilePath FROM IndependentMedia WHERE FilePath = :f LIMIT 1',
      { ':f': filePath }
    );
    if (!dup && hash.length > 0) {
      dup = queryOne<{ IndependentMediaId: number; FilePath: string }>(
        mainDb,
        'SELECT IndependentMediaId, FilePath FROM IndependentMedia WHERE Hash = :h LIMIT 1',
        { ':h': hash }
      );
    }

    if (dup) {
      mediaMap.set(media.IndependentMediaId, dup.IndependentMediaId);
      mediaFilePathMap.set(filePath, dup.FilePath);
      if (filePath !== dup.FilePath) {
        skippedSecFilePaths.add(filePath);
      }
      continue;
    }

    const origName = typeof media.OriginalFilename === 'string' && media.OriginalFilename.length > 0
      ? media.OriginalFilename
      : filePath;
    const mimeType = typeof media.MimeType === 'string' && media.MimeType.length > 0
      ? media.MimeType
      : 'application/octet-stream';
    const finalHash = hash.length > 0 ? hash : filePath;

    execute(
      mainDb,
      'INSERT OR IGNORE INTO IndependentMedia (OriginalFilename, FilePath, MimeType, Hash) VALUES (:o, :f, :m, :h)',
      { ':o': origName, ':f': filePath, ':m': mimeType, ':h': finalHash }
    );

    // Look up by UNIQUE FilePath instead of last_insert_rowid() to avoid stale IDs
    const inserted = queryOne<{ IndependentMediaId: number; FilePath: string }>(
      mainDb,
      'SELECT IndependentMediaId, FilePath FROM IndependentMedia WHERE FilePath = :f LIMIT 1',
      { ':f': filePath }
    );
    if (inserted) {
      mediaMap.set(media.IndependentMediaId, inserted.IndependentMediaId);
      mediaFilePathMap.set(filePath, inserted.FilePath);
    }
  }

  return { mediaMap, mediaFilePathMap, skippedSecFilePaths };
}

const compareSignatures = (a: string, b: string): number => a.localeCompare(b);

function getMainMediaSignature(db: Database, playlistItemId: number): string[] {
  if (!tableExists(db, 'PlaylistItemIndependentMediaMap')) return [];
  const rows = queryAll<{ IndependentMediaId: number; DurationTicks: number }>(
    db,
    'SELECT IndependentMediaId, DurationTicks FROM PlaylistItemIndependentMediaMap WHERE PlaylistItemId = :pid',
    { ':pid': playlistItemId }
  );
  return rows.map((r) => `${r.IndependentMediaId}:${r.DurationTicks ?? 0}`).sort(compareSignatures);
}

function getSecMappedMediaSignature(
  db: Database,
  playlistItemId: number,
  mediaMap: Map<number, number>
): string[] {
  if (!tableExists(db, 'PlaylistItemIndependentMediaMap')) return [];
  const rows = queryAll<{ IndependentMediaId: number; DurationTicks: number }>(
    db,
    'SELECT IndependentMediaId, DurationTicks FROM PlaylistItemIndependentMediaMap WHERE PlaylistItemId = :pid',
    { ':pid': playlistItemId }
  );
  return rows
    .map((r) => `${mediaMap.get(r.IndependentMediaId) ?? `unmapped_${r.IndependentMediaId}`}:${r.DurationTicks ?? 0}`)
    .sort(compareSignatures);
}

function getMainLocationSignature(db: Database, playlistItemId: number): string[] {
  if (!tableExists(db, 'PlaylistItemLocationMap')) return [];
  const rows = queryAll<{ LocationId: number; MajorMultimediaType: number; BaseDurationTicks: number | null }>(
    db,
    'SELECT LocationId, MajorMultimediaType, BaseDurationTicks FROM PlaylistItemLocationMap WHERE PlaylistItemId = :pid',
    { ':pid': playlistItemId }
  );
  return rows
    .map((r) => `${r.LocationId}:${r.MajorMultimediaType ?? 0}:${r.BaseDurationTicks ?? 'null'}`)
    .sort(compareSignatures);
}

function getSecMappedLocationSignature(
  db: Database,
  playlistItemId: number,
  locationMap: Map<number, number>
): string[] {
  if (!tableExists(db, 'PlaylistItemLocationMap')) return [];
  const rows = queryAll<{ LocationId: number; MajorMultimediaType: number; BaseDurationTicks: number | null }>(
    db,
    'SELECT LocationId, MajorMultimediaType, BaseDurationTicks FROM PlaylistItemLocationMap WHERE PlaylistItemId = :pid',
    { ':pid': playlistItemId }
  );
  return rows
    .map((r) => `${locationMap.get(r.LocationId) ?? `unmapped_${r.LocationId}`}:${r.MajorMultimediaType ?? 0}:${r.BaseDurationTicks ?? 'null'}`)
    .sort(compareSignatures);
}

function getMarkerSignature(db: Database, playlistItemId: number): string[] {
  if (!tableExists(db, 'PlaylistItemMarker')) return [];
  const rows = queryAll<{ Label: string; StartTimeTicks: number; DurationTicks: number; EndTransitionDurationTicks: number }>(
    db,
    'SELECT Label, StartTimeTicks, DurationTicks, EndTransitionDurationTicks FROM PlaylistItemMarker WHERE PlaylistItemId = :pid',
    { ':pid': playlistItemId }
  );
  return rows
    .map((r) => `${r.Label ?? ''}:${r.StartTimeTicks ?? 0}:${r.DurationTicks ?? 0}:${r.EndTransitionDurationTicks ?? 0}`)
    .sort(compareSignatures);
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Checks whether a candidate mainDb PlaylistItem has identical media, location, and marker content
 * to a secDb PlaylistItem, preventing items with matching Labels from colliding across different media.
 */
function arePlaylistItemsEquivalent(
  mainDb: Database,
  secDb: Database,
  mainPlId: number,
  secPlId: number,
  mediaMap: Map<number, number>,
  locationMap: Map<number, number>
): boolean {
  const mainMedia = getMainMediaSignature(mainDb, mainPlId);
  const secMedia = getSecMappedMediaSignature(secDb, secPlId, mediaMap);
  if (!arraysEqual(mainMedia, secMedia)) return false;

  const mainLocs = getMainLocationSignature(mainDb, mainPlId);
  const secLocs = getSecMappedLocationSignature(secDb, secPlId, locationMap);
  if (!arraysEqual(mainLocs, secLocs)) return false;

  const mainMarkers = getMarkerSignature(mainDb, mainPlId);
  const secMarkers = getMarkerSignature(secDb, secPlId);
  return arraysEqual(mainMarkers, secMarkers);
}

/**
 * Merges PlaylistItems and their child media, location, and marker mappings from secDb into mainDb.
 * Scopes deduplication by playlist TagId membership and underlying media/location signatures.
 */
export function mergePlaylistItems(
  mainDb: Database,
  secDb: Database,
  tagMap: Map<number, number>,
  locationMap: Map<number, number>,
  mediaMap: Map<number, number>,
  mediaFilePathMap: Map<string, string>,
  stats: { playlistsMerged: number },
  details: Pick<IMergeDetails, 'mergedPlaylists'>
): Map<number, number> {
  const playlistMap = new Map<number, number>();

  if (!tableExists(secDb, 'PlaylistItem') || !tableExists(mainDb, 'PlaylistItem')) {
    return playlistMap;
  }

  const hasSecTagMap = tableExists(secDb, 'TagMap');
  const hasMainTagMap = tableExists(mainDb, 'TagMap');

  const secPlaylists = queryAll<any>(secDb, 'SELECT * FROM PlaylistItem');
  for (const pl of secPlaylists) {
    // Resolve ThumbnailFilePath through mediaFilePathMap first so Hash-deduplicated thumbnails keep working
    let finalThumb: string | null = null;
    if (pl.ThumbnailFilePath) {
      const remappedThumb = mediaFilePathMap.get(pl.ThumbnailFilePath);
      if (remappedThumb) {
        finalThumb = remappedThumb;
      } else {
        const thumbValid = queryOne(
          mainDb,
          'SELECT 1 FROM IndependentMedia WHERE FilePath = :f LIMIT 1',
          { ':f': pl.ThumbnailFilePath }
        );
        finalThumb = thumbValid ? pl.ThumbnailFilePath : null;
      }
    }

    // Determine which mainDb playlist TagId(s) this secDb PlaylistItem belongs to
    const secTargetMainTagIds = new Set<number>();
    if (hasSecTagMap) {
      const secPlTags = queryAll<{ TagId: number }>(
        secDb,
        'SELECT TagId FROM TagMap WHERE PlaylistItemId = :pid',
        { ':pid': pl.PlaylistItemId }
      );
      for (const row of secPlTags) {
        const mappedTid = tagMap.get(row.TagId);
        if (mappedTid !== undefined) secTargetMainTagIds.add(mappedTid);
      }
    }

    // Find candidates in mainDb with matching metadata, then filter by playlist scope + exact content
    const candidates = queryAll<{ PlaylistItemId: number }>(
      mainDb,
      `SELECT PlaylistItemId FROM PlaylistItem 
       WHERE IFNULL(Label, '') = :l 
         AND IFNULL(StartTrimOffsetTicks, -1) = :s 
         AND IFNULL(EndTrimOffsetTicks, -1) = :e 
         AND Accuracy = :a 
         AND EndAction = :ea 
         AND IFNULL(ThumbnailFilePath, '') = :t`,
      {
        ':l': pl.Label ?? '',
        ':s': pl.StartTrimOffsetTicks ?? -1,
        ':e': pl.EndTrimOffsetTicks ?? -1,
        ':a': pl.Accuracy ?? 1,
        ':ea': pl.EndAction ?? 0,
        ':t': finalThumb ?? '',
      }
    );

    let matchedMainPlId: number | null = null;
    for (const cand of candidates) {
      // Never reuse a PlaylistItem belonging to a different playlist
      if (hasMainTagMap && secTargetMainTagIds.size > 0) {
        const candTags = queryAll<{ TagId: number }>(
          mainDb,
          'SELECT TagId FROM TagMap WHERE PlaylistItemId = :pid',
          { ':pid': cand.PlaylistItemId }
        );
        if (candTags.length > 0) {
          const sharesPlaylist = candTags.some((ct) => secTargetMainTagIds.has(ct.TagId));
          if (!sharesPlaylist) continue;
        }
      }

      if (arePlaylistItemsEquivalent(mainDb, secDb, cand.PlaylistItemId, pl.PlaylistItemId, mediaMap, locationMap)) {
        matchedMainPlId = cand.PlaylistItemId;
        break;
      }
    }

    if (matchedMainPlId !== null) {
      playlistMap.set(pl.PlaylistItemId, matchedMainPlId);
      continue;
    }

    const safeLabel = typeof pl.Label === 'string' && pl.Label.trim().length > 0 ? pl.Label : 'Playlist item';
    const safeEndAction = [0, 1, 2, 3].includes(pl.EndAction) ? pl.EndAction : 0;

    execute(
      mainDb,
      'INSERT INTO PlaylistItem (Label, StartTrimOffsetTicks, EndTrimOffsetTicks, Accuracy, EndAction, ThumbnailFilePath) VALUES (:l, :s, :e, :a, :ea, :t)',
      {
        ':l': safeLabel,
        ':s': pl.StartTrimOffsetTicks ?? null,
        ':e': pl.EndTrimOffsetTicks ?? null,
        ':a': pl.Accuracy ?? 1,
        ':ea': safeEndAction,
        ':t': finalThumb,
      }
    );
    const newIdRow = queryOne<{ id: number }>(mainDb, 'SELECT last_insert_rowid() AS id');
    if (!newIdRow) continue;

    playlistMap.set(pl.PlaylistItemId, newIdRow.id);
    stats.playlistsMerged++;
    details.mergedPlaylists.push({ name: safeLabel });

    // PlaylistItemIndependentMediaMap
    if (tableExists(secDb, 'PlaylistItemIndependentMediaMap') && tableExists(mainDb, 'PlaylistItemIndependentMediaMap')) {
      const secMediaMaps = queryAll<any>(
        secDb,
        'SELECT * FROM PlaylistItemIndependentMediaMap WHERE PlaylistItemId = :pid',
        { ':pid': pl.PlaylistItemId }
      );
      for (const mm of secMediaMaps) {
        const mappedMediaId = mediaMap.get(mm.IndependentMediaId);
        if (mappedMediaId) {
          execute(
            mainDb,
            'INSERT OR IGNORE INTO PlaylistItemIndependentMediaMap (PlaylistItemId, IndependentMediaId, DurationTicks) VALUES (:pid, :mid, :d)',
            { ':pid': newIdRow.id, ':mid': mappedMediaId, ':d': mm.DurationTicks ?? 0 }
          );
        }
      }
    }

    // PlaylistItemLocationMap
    if (tableExists(secDb, 'PlaylistItemLocationMap') && tableExists(mainDb, 'PlaylistItemLocationMap')) {
      const secLocMaps = queryAll<any>(
        secDb,
        'SELECT * FROM PlaylistItemLocationMap WHERE PlaylistItemId = :pid',
        { ':pid': pl.PlaylistItemId }
      );
      for (const lm of secLocMaps) {
        const mappedLocId = locationMap.get(lm.LocationId);
        if (mappedLocId) {
          execute(
            mainDb,
            'INSERT OR IGNORE INTO PlaylistItemLocationMap (PlaylistItemId, LocationId, MajorMultimediaType, BaseDurationTicks) VALUES (:pid, :lid, :m, :b)',
            { ':pid': newIdRow.id, ':lid': mappedLocId, ':m': lm.MajorMultimediaType ?? 0, ':b': lm.BaseDurationTicks ?? null }
          );
        }
      }
    }

    // PlaylistItemMarker
    const markerMap = new Map<number, number>();
    if (tableExists(secDb, 'PlaylistItemMarker') && tableExists(mainDb, 'PlaylistItemMarker')) {
      const secMarkers = queryAll<any>(
        secDb,
        'SELECT * FROM PlaylistItemMarker WHERE PlaylistItemId = :pid',
        { ':pid': pl.PlaylistItemId }
      );
      for (const mk of secMarkers) {
        execute(
          mainDb,
          'INSERT INTO PlaylistItemMarker (PlaylistItemId, Label, StartTimeTicks, DurationTicks, EndTransitionDurationTicks) VALUES (:pid, :l, :s, :d, :e)',
          {
            ':pid': newIdRow.id,
            ':l': mk.Label ?? '',
            ':s': mk.StartTimeTicks ?? 0,
            ':d': mk.DurationTicks ?? 0,
            ':e': mk.EndTransitionDurationTicks ?? 0,
          }
        );
        const newMkRow = queryOne<{ id: number }>(mainDb, 'SELECT last_insert_rowid() AS id');
        if (newMkRow) markerMap.set(mk.PlaylistItemMarkerId, newMkRow.id);
      }
    }

    // PlaylistItemMarkerBibleVerseMap & PlaylistItemMarkerParagraphMap
    if (markerMap.size > 0) {
      if (tableExists(secDb, 'PlaylistItemMarkerBibleVerseMap') && tableExists(mainDb, 'PlaylistItemMarkerBibleVerseMap')) {
        for (const [secMkId, mainMkId] of markerMap.entries()) {
          const secVerseMaps = queryAll<any>(
            secDb,
            'SELECT * FROM PlaylistItemMarkerBibleVerseMap WHERE PlaylistItemMarkerId = :mid',
            { ':mid': secMkId }
          );
          for (const vm of secVerseMaps) {
            execute(
              mainDb,
              'INSERT OR IGNORE INTO PlaylistItemMarkerBibleVerseMap (PlaylistItemMarkerId, VerseId) VALUES (:mid, :vid)',
              { ':mid': mainMkId, ':vid': vm.VerseId }
            );
          }
        }
      }

      if (tableExists(secDb, 'PlaylistItemMarkerParagraphMap') && tableExists(mainDb, 'PlaylistItemMarkerParagraphMap')) {
        for (const [secMkId, mainMkId] of markerMap.entries()) {
          const secParaMaps = queryAll<any>(
            secDb,
            'SELECT * FROM PlaylistItemMarkerParagraphMap WHERE PlaylistItemMarkerId = :mid',
            { ':mid': secMkId }
          );
          for (const pm of secParaMaps) {
            execute(
              mainDb,
              'INSERT OR IGNORE INTO PlaylistItemMarkerParagraphMap (PlaylistItemMarkerId, MepsDocumentId, ParagraphIndex, MarkerIndexWithinParagraph) VALUES (:mid, :meps, :pi, :mi)',
              { ':mid': mainMkId, ':meps': pm.MepsDocumentId, ':pi': pm.ParagraphIndex, ':mi': pm.MarkerIndexWithinParagraph }
            );
          }
        }
      }
    }
  }

  return playlistMap;
}
