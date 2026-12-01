import qrcode from 'qrcode-generator'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { OPTION_LETTERS, type ScreenState, type Welcome } from '../../../shared/protocol.ts'
import { Bug, Check, Cross, Star, hash01 } from '../lib/art.tsx'
import { serverNow } from '../lib/net.ts'
import { useTicker } from '../lib/store.ts'

interface ViewProps {
  live: ScreenState
  welcome: Welcome
  url: string
}

function secondsLeft(until: number | undefined): number {
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - serverNow()) / 1000))
}

const count = (n: number) => n.toLocaleString('en-US')

// ───────────────────────── snow ─────────────────────────

const FLAKES = Array.from({ length: 46 }, (_, i) => ({
  left: hash01(i, 11) * 100,
  size: 1 + hash01(i, 12) * 1.7,
  fall: 16 + hash01(i, 13) * 20,
  delay: -hash01(i, 14) * 36,
  drift: (hash01(i, 15) - 0.5) * 9,
  alpha: 0.14 + hash01(i, 16) * 0.3,
  glyph: '*·+*·'[i % 5],
}))

/** Slow snow made of terminal characters. It only falls on the quiet screens. */
export function Snow() {
  return (
    <div class="snow mono" aria-hidden="true">
      {FLAKES.map((f, i) => (
        <span
          key={i}
          style={{
            left: `${f.left}%`,
            fontSize: `${f.size}rem`,
            opacity: f.alpha,
            animationDuration: `${f.fall}s`,
            animationDelay: `${f.delay}s`,
            '--drift': `${f.drift}rem`,
          }}
        >
          {f.glyph}
        </span>
      ))}
    </div>
  )
}

// ───────────────────────── lobby ─────────────────────────

/** QR code drawn locally as one SVG path: no image service involved. */
function Qr({ text }: { text: string }) {
  const { d, n } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const n = qr.getModuleCount()
    let d = ''
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`
      }
    }
    return { d, n }
  }, [text])
  return (
    <svg class="qr" viewBox={`-2 -2 ${n + 4} ${n + 4}`} shape-rendering="crispEdges" role="img" aria-label="QR code to join">
      <rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

function Lobby({ live, url }: ViewProps) {
  const pretty = url.replace(/^https?:\/\//, '').replace(/\/$/, '')
  const { red, green } = live.teams
  return (
    <section class="lobby">
      <div class="qr-card">
        <Qr text={url} />
      </div>
      <div class="lobby-side">
        <h1>Scan to become tonight’s on-call engineer</h1>
        <p class="url mono">{pretty}</p>
        <p class="online">
          <span>Engineers online:</span>
          <b key={live.online} class="pop mono">
            {live.online}
          </b>
        </p>
        <div class="tug">
          <div class="tug-bar">
            <i class="red" style={{ flexGrow: red || 1 }} />
            <i class="green" style={{ flexGrow: green || 1 }} />
          </div>
          <div class="tug-labels">
            <span class="red">
              Team Red{' '}
              <b key={red} class="pop mono">
                {red}
              </b>
            </span>
            <span class="green">
              <b key={green} class="pop mono">
                {green}
              </b>{' '}
              Team Green
            </span>
          </div>
        </div>
      </div>
    </section>
  )
}

// ───────────────────────── warm-up ─────────────────────────

const BULB_COLORS = ['red', 'green', 'snow'] as const

/** Two swags of wire with bulbs hanging from them, laid out on a 1700 × 450 canvas. */
const GARLAND = (() => {
  const width = 1700
  const swag = width / 5
  const sag = 86
  const rows = [
    { y: 34, n: 15, phase: 0 },
    { y: 236, n: 14, phase: 0.5 },
  ]
  const wireY = (x: number, row: (typeof rows)[number]) => {
    const u = (((x / swag + row.phase) % 1) + 1) % 1
    return row.y + sag * 4 * u * (1 - u)
  }
  const wires = rows.map((row) => {
    let d = ''
    for (let x = 0; x <= width; x += 10) d += `${x === 0 ? 'M' : 'L'}${x} ${wireY(x, row).toFixed(1)}`
    return d
  })
  const bulbs = rows.flatMap((row, r) =>
    Array.from({ length: row.n }, (_, i) => {
      const x = ((i + 0.5) * width) / row.n
      return {
        x,
        y: wireY(x, row),
        tilt: (hash01(r, i) - 0.5) * 22,
        color: BULB_COLORS[(i + r) % 3]!,
      }
    }),
  )
  return { width, wires, bulbs }
})()

const BULBS = GARLAND.bulbs.length

function Warmup({ live }: ViewProps) {
  useTicker(15)
  const litUntil = useRef<number[]>(new Array(BULBS).fill(0))
  const seen = useRef({ taps: live.warmTaps, at: Date.now() })

  // The harder the room taps, the more of the string is lit. The lit bulbs are
  // picked afresh every time, so a full room makes it shimmer, not just glow.
  useEffect(() => {
    const now = Date.now()
    const fresh = live.warmTaps - seen.current.taps
    const seconds = Math.max(0.1, (now - seen.current.at) / 1000)
    seen.current = { taps: live.warmTaps, at: now }
    if (fresh <= 0) return
    const fullRoom = Math.max(6, live.active * 4)
    const share = Math.min(0.75, fresh / seconds / fullRoom)
    const n = Math.max(1, Math.round(share * BULBS))
    for (let i = 0; i < n; i++) {
      litUntil.current[Math.floor(Math.random() * BULBS)] = now + 180 + Math.random() * 260
    }
  }, [live.warmTaps])

  const now = Date.now()
  return (
    <section class="warmup">
      <svg class="garland" viewBox={`0 -10 ${GARLAND.width} 460`} aria-hidden="true">
        <defs>
          {(['red', 'green', 'snow'] as const).map((c) => (
            <radialGradient key={c} id={`halo-${c}`}>
              <stop offset="0" class={`halo-in ${c}`} />
              <stop offset="1" class={`halo-out ${c}`} />
            </radialGradient>
          ))}
        </defs>
        {GARLAND.wires.map((d, i) => (
          <path key={i} class="wire" d={d} />
        ))}
        {GARLAND.bulbs.map((b, i) => (
          <g
            key={i}
            class={`bulb ${b.color} ${litUntil.current[i]! > now ? 'on' : ''}`}
            transform={`translate(${b.x.toFixed(1)} ${b.y.toFixed(1)}) rotate(${b.tilt.toFixed(1)})`}
          >
            <circle class="halo" cy="46" r="92" fill={`url(#halo-${b.color})`} />
            <rect class="socket" x="-10" y="-3" width="20" height="20" rx="4" />
            <ellipse class="glass" cy="46" rx="24" ry="32" />
          </g>
        ))}
      </svg>
      <h1>Tap your phone!</h1>
      <p class="tally">
        <b class="mono">{count(live.warmTaps)}</b>
        <span>taps received</span>
      </p>
    </section>
  )
}

// ───────────────────────── vote ─────────────────────────

function Vote({ live, welcome }: ViewProps) {
  useTicker(10)
  const round = live.cue.round ?? 0
  const bug = welcome.bugs[round]
  const votes = live.votes[round]
  if (!bug || !votes) return null

  const sub = live.cue.sub
  const open = sub === 'open'
  const passed = sub === 'passed'
  const winner = open ? null : votes.winner
  const most = Math.max(1, ...votes.counts)
  const total = votes.counts.reduce((a, b) => a + b, 0)
  const left = secondsLeft(live.endsAt)

  return (
    <section class={`build ${sub}`}>
      <header class="build-head mono">
        <span class="build-id">
          <span>build #1224</span>
          <span>
            step {round + 1}/{welcome.bugs.length}
          </span>
        </span>
        <span key={passed ? 'pass' : 'fail'} class={`chip ${passed ? 'pass' : 'fail'}`}>
          {passed ? 'PASSED' : 'FAILED'}
        </span>
      </header>

      <p class={`err mono ${passed ? 'fixed' : ''}`}>
        {passed ? <Check /> : <Cross />}
        <span>{bug.error}</span>
      </p>

      <ul class="bars">
        {bug.options.map((text, i) => (
          <li key={i} class={winner === i ? 'winner' : winner !== null ? 'lost' : ''}>
            <b class="mono">{OPTION_LETTERS[i]}</b>
            <span class="track">
              <i style={{ width: `${(votes.counts[i]! / most) * 100}%` }} />
              <span class="opt">{text}</span>
            </span>
            <span class="n mono">{votes.counts[i]}</span>
          </li>
        ))}
      </ul>

      <footer class="build-foot">
        {open ? (
          <>
            <span class={`clock mono ${left <= 3 ? 'hot' : ''}`}>{left}</span>
            <span class="foot-note">
              seconds to vote
              <br />
              {total} {total === 1 ? 'vote' : 'votes'} in
            </span>
          </>
        ) : passed ? (
          <span class="result pass mono">
            <Check /> fix deployed to staging
          </span>
        ) : (
          <span class="result mono">
            fix selected: {winner !== null ? `${OPTION_LETTERS[winner]}, ${bug.options[winner]}` : '…'}
          </span>
        )}
      </footer>
    </section>
  )
}

/** The build pipeline as a string of lights: one lamp per bug, green once it is fixed. */
export function Pipeline({ live }: { live: ScreenState }) {
  const current = live.cue.phase === 'vote' ? live.cue.round : undefined
  return (
    <aside class="pipeline">
      <h2 class="mono">pipeline</h2>
      <ol>
        {live.votes.map((v, r) => {
          const state = v.passed ? 'pass' : current === r ? 'fail' : 'wait'
          return (
            <li key={r} class={state}>
              <i class="lamp">{state === 'pass' ? <Check /> : state === 'fail' ? <Cross /> : null}</i>
              <span class="mono">bug {r + 1}</span>
              <b class="mono">{state === 'pass' ? 'PASSED' : state === 'fail' ? 'FAILED' : 'QUEUED'}</b>
            </li>
          )
        })}
      </ol>
    </aside>
  )
}

// ───────────────────────── alarm ─────────────────────────

function Escape() {
  return (
    <section class="escape">
      <i class="tape top" />
      <i class="tape bottom" />
      <div class="escapee">
        <Bug />
      </div>
      <p class="mono warning">WARNING</p>
      <h1>1 bug escaped into the audience</h1>
    </section>
  )
}

// ───────────────────────── bug hunt ─────────────────────────

const COLS = 26
const ROWS = 9
const SEATS = COLS * ROWS
const DIGITS = '0123456789'.split('')

/** A counter whose digits roll, like a mechanical one. */
function Odometer({ value }: { value: number }) {
  const digits = String(value).split('')
  return (
    <span class="odo mono" aria-label={String(value)}>
      {digits.map((d, i) => (
        <span class="odo-col" key={digits.length - i} aria-hidden="true">
          <span class="odo-strip" style={{ transform: `translateY(-${Number(d) * 10}%)` }}>
            {DIGITS.map((n) => (
              <span key={n}>{n}</span>
            ))}
          </span>
        </span>
      ))}
    </span>
  )
}

function Potato({ live }: ViewProps) {
  useTicker(10)
  const p = live.potato
  const done = live.cue.sub === 'done'
  const now = serverNow()
  const countIn = live.startsAt !== undefined && now < live.startsAt ? Math.ceil((live.startsAt - now) / 1000) : 0
  const bugs = p?.hops ?? []
  const left = secondsLeft(live.endsAt)

  return (
    <section class={`hunt ${done ? 'done' : ''}`}>
      <header class="hunt-head">
        <div class={`hunt-clock mono ${!done && countIn === 0 && left <= 5 ? 'hot' : ''}`}>
          {done ? <Check /> : countIn > 0 ? countIn : left}
        </div>
        <div class="hunt-title">
          {done ? (
            <h1>{bugs.length === 1 ? 'Bug captured!' : `${p?.caught ?? bugs.length} bugs captured!`}</h1>
          ) : countIn > 0 ? (
            <h1>Get ready…</h1>
          ) : (
            <h1>{bugs.length === 1 ? 'Don’t hold the bug!' : `${bugs.length} bugs on the loose!`}</h1>
          )}
        </div>
        <p class="passes">
          <Odometer value={p?.passes ?? 0} />
          <span>passes</span>
        </p>
      </header>

      <div class="seats">
        {Array.from({ length: SEATS }, (_, i) => (
          <i key={i} class="seat" />
        ))}
        {countIn === 0 &&
          bugs.map((hops, i) => {
            const seat = Math.floor(hash01(i, hops) * SEATS)
            const x = ((seat % COLS) + 0.5) / COLS
            const y = (Math.floor(seat / COLS) + 0.5) / ROWS
            const turn = Math.round(hash01(hops, i + 7) * 360)
            return (
              <span key={i} class="loose-bug" style={{ left: `${x * 100}%`, top: `${y * 100}%` }}>
                <span style={{ transform: `rotate(${turn}deg)` }}>
                  <Bug />
                </span>
              </span>
            )
          })}
      </div>
    </section>
  )
}

// ───────────────────────── interlude ─────────────────────────

function Interlude() {
  return (
    <section class="interlude">
      <h1 class="mono">
        Ready to deploy…
        <i class="caret" />
      </h1>
    </section>
  )
}

// ───────────────────────── lights and deploy ─────────────────────────

const TREE_ROWS = 12
const TREE_DOTS: { row: number; col: number; order: number }[] = []
{
  // Row 0 is the tip. Lighting order runs from the bottom row up.
  let order = 0
  for (let row = TREE_ROWS - 1; row >= 0; row--) {
    for (let col = 0; col <= row; col++) TREE_DOTS.push({ row, col, order: order++ })
  }
}

function Tree({ pct, redShare, star }: { pct: number; redShare: number; star: boolean }) {
  const lit = Math.round(pct * TREE_DOTS.length)
  return (
    <div class="tree">
      <div class={`star ${star ? 'on' : ''}`}>
        <Star />
      </div>
      {TREE_DOTS.map((dot) => {
        const on = dot.order < lit
        const color = hash01(dot.row, dot.col) < redShare ? 'red' : 'green'
        const x = 50 + (dot.col - dot.row / 2) * (100 / TREE_ROWS)
        const y = ((dot.row + 0.5) / (TREE_ROWS + 1)) * 100
        return <i key={dot.order} class={`dot ${on ? 'on ' + color : ''}`} style={{ left: `${x}%`, top: `${y}%` }} />
      })}
      <i class={`trunk ${pct > 0 ? 'on' : ''}`} />
    </div>
  )
}

function redShareOf(live: ScreenState): number {
  const { red, green } = live.charge
  return red + green === 0 ? 0.5 : red / (red + green)
}

function Lights({ live }: ViewProps) {
  const sub = live.cue.sub
  if (sub !== 'charge') {
    return (
      <section class={`blackout ${sub}`} key="blackout">
        {sub === 'red' && <p class="mono">Team Red</p>}
        {sub === 'green' && <p class="mono">Team Green</p>}
      </section>
    )
  }
  const pct = live.charge.pct
  return (
    <section class="charge" key="charge">
      <Tree pct={pct} redShare={redShareOf(live)} star={false} />
      <div class="charge-side">
        <p class="pct mono">
          {Math.floor(pct * 100)}
          <span>%</span>
        </p>
        <h1>Tap to charge!</h1>
        <p class="split mono">
          <span class="red">{count(live.charge.red)}</span>
          <span class="green">{count(live.charge.green)}</span>
        </p>
      </div>
    </section>
  )
}

const CONFETTI = Array.from({ length: 70 }, (_, i) => ({
  left: hash01(i, 21) * 100,
  delay: hash01(i, 22) * 3.5,
  fall: 3.2 + hash01(i, 23) * 3,
  turn: (hash01(i, 24) - 0.5) * 1400,
  drift: (hash01(i, 25) - 0.5) * 16,
  kind: i % 4,
}))

/** How long the celebration moves before the screen settles into a still picture. */
const SETTLE_MS = 9000

function Deployed({ live }: ViewProps) {
  // After the celebration nothing moves, so a group photo in front of the screen comes out sharp.
  const [still, setStill] = useState(false)
  useEffect(() => {
    const root = document.documentElement
    const timer = setTimeout(() => {
      setStill(true)
      root.classList.add('still')
    }, SETTLE_MS)
    return () => {
      clearTimeout(timer)
      root.classList.remove('still')
    }
  }, [])

  return (
    <section class="deployed">
      {!still && (
        <div class="confetti" aria-hidden="true">
          {CONFETTI.map((c, i) => (
            <i
              key={i}
              class={`k${c.kind}`}
              style={{
                left: `${c.left}%`,
                animationDelay: `${c.delay}s`,
                animationDuration: `${c.fall}s`,
                '--turn': `${c.turn}deg`,
                '--drift': `${c.drift}rem`,
              }}
            />
          ))}
        </div>
      )}
      <Tree pct={1} redShare={redShareOf(live)} star={true} />
      <div class="charge-side">
        <p class="deployed-tag mono">DEPLOYED.</p>
        <h1>Merry Christmas from the team!</h1>
      </div>
    </section>
  )
}

export function View(props: ViewProps) {
  switch (props.live.cue.phase) {
    case 'lobby':
      return <Lobby {...props} />
    case 'warmup':
      return <Warmup {...props} />
    case 'vote':
      return <Vote key={`vote-${props.live.cue.round}`} {...props} />
    case 'escape':
      return <Escape />
    case 'potato':
      return <Potato key={`hunt-${props.live.cue.round}`} {...props} />
    case 'interlude':
      return <Interlude />
    case 'lights':
      return <Lights {...props} />
    case 'deployed':
      return <Deployed {...props} />
  }
}
