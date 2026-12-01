/**
 * Keeps the phone's screen on for the length of the show.
 *
 * First choice is the Screen Wake Lock API. The browser releases the lock
 * whenever the page is hidden, so it is requested again each time the page
 * comes back.
 *
 * Where the API is missing or refuses (older iPhones, some in-app browsers,
 * any page not served over HTTPS), iPhones fall back to the long-standing
 * workaround: a tiny silent video playing in a corner. WebKit keeps the
 * display on only for a video that has an audio track, is not muted and does
 * not use the `loop` attribute, so the clip carries a silent track and is
 * rewound by hand before it ends.
 *
 * The fallback is not used on Android: Chrome there has had the API since
 * 2020, and several Android in-app browsers take any playing <video> over
 * into their own full-screen player, which would be far worse than a screen
 * that dims.
 *
 * Both paths have to start from a tap, so `keepAwake` is called on every one.
 *
 * Diagnostics: `?wake=video` forces the video path, `?wake=off` disables both.
 *
 * web/public/keepawake.mp4 was generated with:
 *   ffmpeg -f lavfi -i color=c=black:s=64x64:r=10 -f lavfi -i anullsrc=r=44100:cl=mono -t 10 \
 *     -c:v libx264 -profile:v baseline -level 3.0 -pix_fmt yuv420p -g 10 -tune stillimage \
 *     -c:a aac -b:a 8k -movflags +faststart -map_metadata -1 keepawake.mp4
 */

export type WakeMethod = 'none' | 'native' | 'video'

interface Sentinel {
  release(): Promise<void>
  addEventListener(type: 'release', listener: () => void): void
}

const VIDEO_URL = '/keepawake.mp4'
/** The clip is ten seconds long; playback jumps back before it can end. */
const REWIND_AFTER_S = 7

const forced = new URLSearchParams(location.search).get('wake')
const nativeApi =
  forced === 'video' || forced === 'off'
    ? undefined
    : (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } }).wakeLock

let wanted = false
let listening = false
let lock: Sentinel | null = null
let useVideo = false
let video: HTMLVideoElement | null = null
let videoLoaded = false
let videoPlaying = false

/** What is keeping the screen on right now. */
export function wakeMethod(): WakeMethod {
  if (lock) return 'native'
  return videoPlaying ? 'video' : 'none'
}

function videoAllowed(): boolean {
  if (forced === 'off') return false
  if (forced === 'video') return true
  const ua = navigator.userAgent
  // iPadOS reports itself as a Mac; the touch screen gives it away.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
}

function prepareVideo(): void {
  if (video || !videoAllowed()) return
  useVideo = true
  const v = document.createElement('video')
  video = v
  for (const attr of ['playsinline', 'webkit-playsinline', 'x5-playsinline', 'disableremoteplayback']) {
    v.setAttribute(attr, '')
  }
  v.setAttribute('x5-video-player-type', 'h5-page')
  v.setAttribute('title', 'Deploy Before Christmas')
  v.setAttribute('aria-hidden', 'true')
  v.preload = 'auto'
  v.style.cssText =
    'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1'

  v.addEventListener('timeupdate', () => {
    if (v.currentTime > REWIND_AFTER_S) v.currentTime = Math.random()
  })
  v.addEventListener('ended', () => {
    v.currentTime = 0
    playVideo()
  })
  v.addEventListener('playing', () => (videoPlaying = true))
  v.addEventListener('pause', () => (videoPlaying = false))
  document.body.appendChild(v)

  // Loaded whole and handed over as a blob, so playback never depends on
  // the network or on range requests once the show is running.
  fetch(VIDEO_URL)
    .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
    .then((blob) => {
      v.src = URL.createObjectURL(blob)
      videoLoaded = true
      if (wanted) playVideo()
    })
    .catch(() => {
      // No clip, no fallback. The page still works; the screen may dim.
    })
}

function playVideo(): void {
  if (!video || !videoLoaded || document.hidden || !video.paused) return
  // Refused when not called from a tap; the next tap tries again.
  video.play().catch(() => {})
}

async function acquireNative(api: NonNullable<typeof nativeApi>): Promise<void> {
  if (lock) return
  try {
    const sentinel = await api.request('screen')
    lock = sentinel
    sentinel.addEventListener('release', () => {
      if (lock === sentinel) lock = null
    })
  } catch {
    // Refused. On an iPhone the video takes over from the next tap on.
    prepareVideo()
  }
}

function resume(): void {
  if (!wanted || document.hidden) return
  if (useVideo) playVideo()
  else if (nativeApi) void acquireNative(nativeApi)
}

// Without the API the clip is fetched right away, so that the very first tap can start it.
if (!nativeApi) prepareVideo()

/** Call from a tap handler. Safe to call on every tap. */
export function keepAwake(): void {
  wanted = true
  if (!listening) {
    listening = true
    document.addEventListener('visibilitychange', resume)
  }
  resume()
}
