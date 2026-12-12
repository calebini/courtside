import {normalizeYouTubeMediaReference} from '@/courtside/core/statkeeper-media';

export type EvidenceMedia = {provider: string; providerAssetId: string};
export type YouTubeEvidenceTarget =
  | {status: 'available'; videoId: string; timestampMs: number; href: string}
  | {status: 'evidence_unavailable'};

/** Derive navigation only. The embed retains milliseconds while the provider link starts
 * at the containing second, so it never rounds past the event. */
export function youtubeEvidenceTarget(media: EvidenceMedia | null, timestampMs: number): YouTubeEvidenceTarget {
  if (media?.provider !== 'youtube' || !Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    return {status: 'evidence_unavailable'};
  }
  try {
    const {providerAssetId: videoId} = normalizeYouTubeMediaReference({
      kind: 'provider_asset_id', value: media.providerAssetId
    });
    if (videoId !== media.providerAssetId) return {status: 'evidence_unavailable'};
    const query = new URLSearchParams({v: videoId, t: `${Math.floor(timestampMs / 1000)}s`});
    return {status: 'available', videoId, timestampMs, href: `https://www.youtube.com/watch?${query}`};
  } catch {
    return {status: 'evidence_unavailable'};
  }
}
