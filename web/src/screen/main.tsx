import type { ScreenState, Welcome } from '../../../shared/protocol.ts'
import { openSocket, syncClock } from '../lib/net.ts'
import { createStore, mount } from '../lib/store.ts'
import { onSoundChange, play, soundStatus, toggleMute, unlockSound, type SoundStatus } from './sound.ts'
import { soundFor, type Moment } from './soundcue.ts'
import { Pipeline, Snow, View } from './views.tsx'
import '../lib/theme.css'
import './screen.css'

interface ScreenModel {
  connected: boolean
  welcome: Welcome | null
  live: ScreenState | null
  sound: SoundStatus
}

const store = createStore<ScreenModel>({ connected: false, welcome: null, live: null, sound: soundStatus() })

const SOUND_NOTE: Record<SoundStatus, string | null> = {
  off: null,
  locked: 'Sound is off. Click this screen once to turn it on',
  on: 'Sound on. M mutes, F goes full screen',
  muted: 'Sound muted. Press M to unmute',
}

function App({ live, welcome, connected, sound }: ScreenModel) {
  if (!live || !welcome) return <div class="boot mono">Connecting…</div>

  const phase = live.cue.phase
  // The pipeline stays on screen while bugs are being fixed and when the alarm goes off.
  const withPipeline = phase === 'vote' || phase === 'escape'
  const url = welcome.publicUrl ?? location.origin + '/'
  // Set-up notes for the operator. Gone once the show is under way.
  const note = phase === 'lobby' ? SOUND_NOTE[sound] : null

  return (
    <div class={`screen phase-${phase} sub-${live.cue.sub ?? 'none'} ${withPipeline ? 'with-pipeline' : ''}`}>
      <Snow />
      <main class="stage">
        <View live={live} welcome={welcome} url={url} />
      </main>
      {withPipeline && <Pipeline live={live} />}
      {note && <div class={`note mono ${sound}`}>{note}</div>}
      {!connected && <div class="net mono">Reconnecting…</div>}
    </div>
  )
}

mount(store, App, document.getElementById('app')!)

const socket = openSocket(() => ({ role: 'screen' }))
socket.on('connect', () => store.set({ connected: true }))
socket.on('disconnect', () => store.set({ connected: false }))
socket.on('welcome', (welcome: Welcome) => store.set({ welcome }))

let last: Moment | null = null
socket.on('live', (live: ScreenState) => {
  syncClock(live.now)
  const now: Moment = { cueIndex: live.cueIndex, cue: live.cue }
  const sound = soundFor(last, now)
  last = now
  if (sound) play(sound)
  store.set({ live })
})

// ── sound and full screen: one click or key press on this page before the show ──

onSoundChange(() => store.set({ sound: soundStatus() }))
window.addEventListener('pointerdown', unlockSound)
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  unlockSound()
  if (e.key === 'm' || e.key === 'M') toggleMute()
  if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen?.().catch(() => {})
  }
})
