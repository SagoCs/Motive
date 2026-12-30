import { fold } from './fold';
import type { IndexedTrack, PlaylistTrackRef } from '../../shared/types';

const DURATION_SANITY_SEC = 10;
const DURATION_CLOSE_SEC = 2;
const DURATION_MARGIN_SEC = 0.25;

const norm = (value: string | null | undefined): string =>
  value == null ? '' : fold(value.trim()).replace(/\s+/g, ' ');

const artistMatches = (track: IndexedTrack, targetArtist: string): boolean => {
  const primary = norm(track.primaryArtist);
  const full = norm(track.artist);
  if (targetArtist === '') return primary === '' && full === '';
  return primary === targetArtist || full === targetArtist;
};

const durationOk = (ref: PlaylistTrackRef, track: IndexedTrack): boolean => {
  if (ref.durationSec == null || track.durationSec == null) return true;
  return Math.abs(track.durationSec - ref.durationSec) <= DURATION_SANITY_SEC;
};

export function buildReconnectTitleIndex(tracks: readonly IndexedTrack[]): Map<string, IndexedTrack[]> {
  const index = new Map<string, IndexedTrack[]>();
  for (const track of tracks) {
    const key = norm(track.title);
    if (key === '') continue;
    const bucket = index.get(key);
    if (bucket === undefined) index.set(key, [track]);
    else bucket.push(track);
  }
  return index;
}

export function findReconnectMatch(
  ref: PlaylistTrackRef,
  tracks: readonly IndexedTrack[],
  titleIndex?: ReadonlyMap<string, readonly IndexedTrack[]>,
): IndexedTrack | null {
  const targetTitle = norm(ref.title);
  if (targetTitle === '') return null;
  const targetArtist = norm(ref.artist);

  const byTitle = titleIndex !== undefined ? titleIndex.get(targetTitle) ?? [] : tracks.filter((t) => norm(t.title) === targetTitle);
  let pool = byTitle.filter((t) => artistMatches(t, targetArtist));
  if (pool.length === 0) return null;

  if (pool.length === 1) {
    const only = pool[0]!;
    return durationOk(ref, only) ? only : null;
  }

  const targetAlbum = norm(ref.album);
  if (targetAlbum !== '') {
    const albumPool = pool.filter((t) => norm(t.album) === targetAlbum);
    if (albumPool.length === 1) {
      const only = albumPool[0]!;
      return durationOk(ref, only) ? only : null;
    }
    if (albumPool.length > 1) pool = albumPool;
  }

  const refDur = ref.durationSec;
  if (refDur == null) return null;

  const scored = pool
    .filter((t): t is IndexedTrack & { durationSec: number } => t.durationSec !== null)
    .map((t) => ({ track: t, diff: Math.abs(t.durationSec - refDur) }))
    .filter((entry) => entry.diff <= DURATION_CLOSE_SEC)
    .sort((a, b) => a.diff - b.diff);

  if (scored.length === 0) return null;
  const best = scored[0]!;
  if (scored.length === 1) return best.track;
  const second = scored[1]!;
  return second.diff - best.diff >= DURATION_MARGIN_SEC ? best.track : null;
}
