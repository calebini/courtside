import {describe, expect, it} from 'vitest';
import {youtubeEvidenceTarget} from '@/courtside/adapters/youtube/evidence-target';

const media = {provider: 'youtube', providerAssetId: 'abc_DEF-123'};

describe('Published video evidence targets', () => {
  it.each([[0, 0], [999, 0], [42125, 42], [3600000, 3600]])(
    'retains the exact %i ms offset and links to the containing second', (timestampMs, second) => {
      expect(youtubeEvidenceTarget(media, timestampMs)).toEqual({
        status: 'available', videoId: media.providerAssetId, timestampMs,
        href: `https://www.youtube.com/watch?v=abc_DEF-123&t=${second}s`
      });
    });

  it.each([null, {...media, provider: 'other'}, {...media, providerAssetId: 'x&list=bad'},
    {...media, providerAssetId: ' x '}, {...media, providerAssetId: ''}, {...media, providerAssetId: 'x'.repeat(129)}
  ])('does not fabricate a link for an invalid identity %j', invalid => {
    expect(youtubeEvidenceTarget(invalid, 42000)).toEqual({status: 'evidence_unavailable'});
  });

  it.each([-1, 0.125, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid offset %s', invalid => {
    expect(youtubeEvidenceTarget(media, invalid)).toEqual({status: 'evidence_unavailable'});
  });
});
