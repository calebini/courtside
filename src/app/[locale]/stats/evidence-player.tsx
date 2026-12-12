'use client';

import {useEffect, useRef, useState} from 'react';
import {useTranslations} from 'next-intl';
import {youtubeEvidenceTarget, type EvidenceMedia, type YouTubeEvidenceTarget} from '@/courtside/adapters/youtube/evidence-target';
import {mountCaptureVideo, type CaptureVideoController} from '@/courtside/adapters/youtube/iframe-player';
import {formatWorkbenchTime} from '@/courtside/core/statkeeper-workbench-input';

type Selection = {eventId: string; target: Extract<YouTubeEvidenceTarget, {status: 'available'}>};
type Playback = 'idle' | 'loading' | 'ready' | 'evidence_unavailable';

export function EvidencePlayer({media, events}: {
  media: EvidenceMedia | null;
  events: readonly {eventId: string; timestampMs: number; label: string}[];
}) {
  const t = useTranslations('MemberStats');
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<CaptureVideoController | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [status, setStatus] = useState<Playback>('idle');
  const [mount, setMount] = useState<Selection['target'] | null>(null);
  const failed = status === 'evidence_unavailable';

  // Load YouTube only after an explicit selection. Subsequent seeks reuse one iframe.
  useEffect(() => {
    if (!mount || !host.current) return;
    const abort = new AbortController();
    const element = document.createElement('div');
    host.current.replaceChildren(element);
    function unavailable() {
      if (abort.signal.aborted) return;
      player.current = null;
      setStatus('evidence_unavailable');
      setMount(null);
    }
    void mountCaptureVideo(element, mount.videoId, mount.timestampMs, abort.signal, unavailable)
      .then(controller => {
        if (abort.signal.aborted) return;
        player.current = controller;
        setStatus('ready');
        controller.play();
      }).catch(unavailable);
    return () => {
      player.current = null;
      abort.abort();
    };
  }, [mount]);

  function watch(next: Selection) {
    setSelection(next);
    if (!player.current) {
      setStatus('loading');
      setMount(next.target);
      return;
    }
    try {
      player.current.seek(next.target.timestampMs);
      player.current.play();
    } catch {
      setStatus('evidence_unavailable');
      setMount(null);
    }
  }

  if (!events.length) return null;
  const rows = events.map(event => ({...event, target: youtubeEvidenceTarget(media, event.timestampMs)}));
  const unavailable = failed || rows.every(row => row.target.status === 'evidence_unavailable');
  return <div className="member-evidence-player" data-status={unavailable ? 'evidence_unavailable' : status}>
    <div ref={host} className="member-evidence-video" hidden={!mount}/>
    {status === 'loading' && <p className="member-evidence-status" role="status">{t('evidenceLoading')}</p>}
    {unavailable && <p className="member-evidence-status" role="status">
      {t('evidenceUnavailable')}{' '}
      {failed && selection && <button type="button" onClick={() => watch(selection)}>{t('retryEvidence')}</button>}
    </p>}
    <ol className="member-evidence-events">
      {rows.map(({eventId, timestampMs, label, target}) => {
        return <li key={eventId} aria-current={selection?.eventId === eventId} data-status={failed ? status : target.status}>
          <span>{label}</span>
          <div className="member-evidence-actions">
            {target.status === 'available' && !failed ? <>
              <button type="button" disabled={status === 'loading'} onClick={() => watch({eventId, target})}>
                {t('seekEvidence', {time: formatWorkbenchTime(target.timestampMs)})}
              </button>
              <a href={target.href} target="_blank" rel="noopener noreferrer">{t('openEvidence')}</a>
            </> : <>
              {Number.isSafeInteger(timestampMs) && timestampMs >= 0 && <span>{formatWorkbenchTime(timestampMs)}</span>}
              {!unavailable && <span>{t('evidenceUnavailable')}</span>}
            </>}
          </div>
        </li>;
      })}
    </ol>
  </div>;
}
