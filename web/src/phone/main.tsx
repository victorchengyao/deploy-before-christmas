import { deviceId } from '../lib/device.ts'
import { mount, useTicker } from '../lib/store.ts'
import { wakeMethod } from '../lib/wake.ts'
import { store, transportName, type PhoneModel } from './conn.ts'
import { chromeColor, Splash, Stage, TeamPick } from './views.tsx'
import '../lib/theme.css'
import './phone.css'

const DEBUG = new URLSearchParams(location.search).has('debug')

/** One line of facts for whoever is testing on a real phone. Shown with `?debug` in the address. */
function Diagnostics() {
  useTicker(1)
  return (
    <div class="diag mono">
      link:{transportName()} · wake:{wakeMethod()} · id:{deviceId().slice(-4)}
    </div>
  )
}

function App({ state, welcome, connected }: PhoneModel) {
  let view
  if (!state || !welcome) view = <Splash />
  else if (!state.you.team) view = <TeamPick />
  else view = <Stage state={state} welcome={welcome} />

  return (
    <div class={`app ${state?.you.team ? 'team-' + state.you.team : ''} ${state ? 'phase-' + state.cue.phase : ''}`}>
      {view}
      {state && !connected && <div class="net mono">Reconnecting…</div>}
      {DEBUG && <Diagnostics />}
    </div>
  )
}

// One screen, one job: no scrolling, zooming, text selection or long-press menus.
document.addEventListener('gesturestart', (e) => e.preventDefault())
document.addEventListener('contextmenu', (e) => e.preventDefault())
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false })

mount(store, App, document.getElementById('app')!)

// The browser's own bars take the colour of the scene where the browser allows it.
const chrome = document.querySelector('meta[name="theme-color"]')
let chromeNow = ''
store.subscribe(() => {
  const color = chromeColor(store.get().state)
  if (color === chromeNow) return
  chromeNow = color
  chrome?.setAttribute('content', color)
})
