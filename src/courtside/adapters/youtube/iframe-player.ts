/** Browser adapter for the official YouTube IFrame API; no player state is ledger authority. */
export interface CaptureVideoController {
  currentTimeMs(): number;
  seek(ms: number): void;
  play(): void;
  pause(): void;
  destroy(): void;
}
interface YouTubePlayer {
  getCurrentTime(): number; seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void; pauseVideo(): void; destroy(): void;
}
interface YouTubeApi {
  Player: new (element: HTMLElement, options: {videoId: string; width: string; height: string;
    playerVars: {origin: string; playsinline: number; start: number};
    events: {onReady: () => void; onError: () => void}}) => YouTubePlayer;
}
declare global { interface Window { YT?: YouTubeApi; onYouTubeIframeAPIReady?: () => void } }
let loading: Promise<YouTubeApi> | null = null;
function loadApi(): Promise<YouTubeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (loading) return loading;
  loading = new Promise<YouTubeApi>((resolve, reject) => {
    const script = document.createElement('script');
    const previous = window.onYouTubeIframeAPIReady;
    const timeout = window.setTimeout(() => { script.remove(); loading = null; reject(new Error('Video API unavailable')); }, 15000);
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (window.YT?.Player) { clearTimeout(timeout); resolve(window.YT); }
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => { clearTimeout(timeout); script.remove(); loading = null; reject(new Error('Video API unavailable')); };
    document.head.appendChild(script);
  });
  return loading;
}
export function videoTimeMilliseconds(seconds: number): number {
  const ms = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(ms)) throw new Error('Video position unavailable');
  return ms;
}
export async function mountCaptureVideo(element: HTMLElement, videoId: string, initialMs: number,
  signal: AbortSignal, onError: () => void): Promise<CaptureVideoController> {
  const api = await loadApi();
  if (signal.aborted) throw new Error('Video mount cancelled');
  return new Promise((resolve, reject) => {
    let usable = false;
    const timeout = window.setTimeout(() => { usable = false; onError(); reject(new Error('Video unavailable')); }, 20000);
    const player = new api.Player(element, {videoId, width: '100%', height: '360',
      playerVars: {origin: window.location.origin, playsinline: 1, start: Math.floor(initialMs / 1000)},
      events: {
        onReady: () => {
          if (signal.aborted) return;
          clearTimeout(timeout); usable = true;
          player.seekTo(initialMs / 1000, true); player.pauseVideo();
          resolve({currentTimeMs: () => { if (!usable) throw new Error('Video unavailable'); return videoTimeMilliseconds(player.getCurrentTime()); },
            seek: (ms) => { if (usable) player.seekTo(ms / 1000, true); }, play: () => player.playVideo(), pause: () => player.pauseVideo(),
            destroy: () => { usable = false; player.destroy(); }});
        },
        onError: () => { clearTimeout(timeout); usable = false; onError(); reject(new Error('Video unavailable')); }
      }});
    signal.addEventListener('abort', () => { clearTimeout(timeout); usable = false; player.destroy(); reject(new Error('Video mount cancelled')); }, {once: true});
  });
}
