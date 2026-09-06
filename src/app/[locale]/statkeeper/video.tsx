'use client';
import {useEffect, useRef} from 'react';
import {mountCaptureVideo, type CaptureVideoController} from '@/courtside/adapters/youtube/iframe-player';

export function CaptureVideo({videoId, initialMs, onController}: {videoId: string; initialMs: number; onController: (controller: CaptureVideoController | null) => void}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    const mount = document.createElement('div'); host.current!.replaceChildren(mount);
    void mountCaptureVideo(mount, videoId, initialMs, abort.signal, () => onController(null))
      .then((controller) => { if (!abort.signal.aborted) onController(controller); })
      .catch(() => { if (!abort.signal.aborted) onController(null); });
    return () => { abort.abort(); onController(null); };
  }, [videoId, initialMs, onController]);
  return <div className="sk-video" ref={host}/>;
}
