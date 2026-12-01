import { useEffect, useRef, useState } from 'preact/hooks'
import { OPTION_LETTERS, type BugDef, type PhoneState, type Team, type Welcome } from '../../../shared/protocol.ts'
import { Bug, Check, Cross, Star, hash01 } from '../lib/art.tsx'
import { serverNow } from '../lib/net.ts'
import { buzz, chooseTeam, tap, throwBug, vote } from './conn.ts'

const TEAM_NAME: Record<Team, string> = { red: 'Team Red', green: 'Team Green' }

/** A dot of light that spreads from where the thumb landed. Never waits for the server. */
function ripple(e: PointerEvent): void {
  const host = e.currentTarget as HTMLElement
  const dot = document.createElement('span')
  dot.className = 'ripple'
  dot.style.left = e.clientX + 'px'
  dot.style.top = e.clientY + 'px'
  dot.addEventListener('animationend', () => dot.remove())
  host.appendChild(dot)
}

/** A quick squeeze-and-release, restarted on every tap. */
function punch(el: HTMLElement | null): void {
  if (!el || typeof el.animate !== 'function') return
  el.animate([{ transform: 'scale(0.9)' }, { transform: 'scale(1)' }], {
    duration: 160,
    easing: 'cubic-bezier(0.2, 1.7, 0.4, 1)',
  })
}

/** A striped bar that runs out exactly when the server clock reaches `endsAt`. */
function Countdown({ startsAt, endsAt }: { startsAt: number; endsAt: number }) {
  const fill = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = fill.current
    if (!el || typeof el.animate !== 'function') return
    const left = Math.max(0, endsAt - serverNow())
    const from = Math.min(1, left / Math.max(1, endsAt - startsAt))
    const anim = el.animate(
      [{ transform: `translateX(${(from - 1) * 100}%)` }, { transform: 'translateX(-100%)' }],
      { duration: left, fill: 'forwards', easing: 'linear' },
    )
    return () => anim.cancel()
  }, [startsAt, endsAt])
  return (
    <div class="countdown">
      <i ref={fill} />
    </div>
  )
}

export function Splash() {
  // The connection keeps retrying by itself. After a while a full reload is worth offering too.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <main class="view center splash">
      <p class="mono">
        Connecting<span class="cursor">_</span>
      </p>
      {slow && (
        <button class="link" onClick={() => location.reload()}>
          Taking a while. Tap to reload
        </button>
      )}
    </main>
  )
}

export function TeamPick() {
  return (
    <main class="view pick">
      <p class="pick-title">Pick the color you’re wearing</p>
      <button class="pick-btn red" onClick={() => chooseTeam('red')}>
        <i class="lamp" />
        <span>Team Red</span>
      </button>
      <button class="pick-btn green" onClick={() => chooseTeam('green')}>
        <i class="lamp" />
        <span>Team Green</span>
      </button>
    </main>
  )
}

function Lobby({ team }: { team: Team }) {
  const other: Team = team === 'red' ? 'green' : 'red'
  return (
    <main class="view center aura lobby" key={team}>
      <i class="lamp idle" />
      <p class="team-name">{TEAM_NAME[team]}</p>
      <h1>You’re in.</h1>
      <p class="lead">Watch the big screen.</p>
      <button class="link" onClick={() => chooseTeam(other)}>
        Switch to {TEAM_NAME[other]}
      </button>
    </main>
  )
}

/** The whole screen is the button. */
function TapZone({ kind, words, idle }: { kind: string; words: string[]; idle: string }) {
  const [count, setCount] = useState(0)
  const word = useRef<HTMLDivElement>(null)
  const hit = (e: PointerEvent) => {
    tap()
    setCount((n) => n + 1)
    ripple(e)
    punch(word.current)
  }
  return (
    <main class={`view tapzone ${kind}`} onPointerDown={hit}>
      <div class="tap-word" ref={word}>
        {words.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div class="tap-count mono">{count || idle}</div>
    </main>
  )
}

/** Four small lamps: which bug this is, and which ones are already fixed. */
function Progress({ round, total, passed }: { round: number; total: number; passed: boolean }) {
  return (
    <div class="progress" aria-label={`Bug ${round + 1} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} class={i < round || (i === round && passed) ? 'pass' : i === round ? 'fail' : ''} />
      ))}
    </div>
  )
}

function Vote({ state, bug, total }: { state: PhoneState; bug: BugDef; total: number }) {
  const round = state.cue.round!
  const open = state.cue.sub === 'open'
  const passed = state.cue.sub === 'passed'
  // The thumb's choice shows at once; the server's record replaces it when voting closes.
  const [local, setLocal] = useState<number | null>(null)
  const mine = open ? (local ?? state.you.vote) : state.you.vote
  const winner = state.winner ?? null

  const pick = (choice: number) => {
    if (!open) return
    setLocal(choice)
    buzz(12)
    vote(round, choice, (accepted) => {
      if (!accepted) setLocal(null)
    })
  }

  return (
    <main class={`view vote ${state.cue.sub}`}>
      <header class="vote-head">
        <Progress round={round} total={total} passed={passed} />
        <span class={`status mono ${passed ? 'pass' : 'fail'}`}>{passed ? 'PASSED' : 'FAILED'}</span>
      </header>

      <p class="error mono">
        {passed ? <Check /> : <Cross />}
        <span>{bug.error}</span>
      </p>

      <div class="options">
        {bug.options.map((text, i) => (
          <button
            key={i}
            class={`option ${mine === i ? 'mine' : ''} ${!open && winner === i ? 'winner' : ''} ${!open && winner !== i ? 'lost' : ''}`}
            disabled={!open}
            onClick={() => pick(i)}
          >
            <b class="mono">{OPTION_LETTERS[i]}</b>
            <span>{text}</span>
            {mine === i && (
              <em>
                <Check />
              </em>
            )}
          </button>
        ))}
      </div>

      <footer class="vote-foot">
        {open && state.startsAt !== undefined && state.endsAt !== undefined ? (
          <Countdown startsAt={state.startsAt} endsAt={state.endsAt} />
        ) : (
          <p class="verdict">
            {mine === null ? 'You didn’t vote' : `You voted ${OPTION_LETTERS[mine]}`}
            {winner !== null && (
              <>
                {' · '}
                <strong>{OPTION_LETTERS[winner]} wins</strong>
              </>
            )}
          </p>
        )}
      </footer>
    </main>
  )
}

function Escape() {
  return (
    <main class="view center alarm">
      <div class="runner">
        <Bug />
      </div>
      <p class="mono warning">WARNING</p>
      <h1>A bug is loose…</h1>
    </main>
  )
}

function Potato({ state }: { state: PhoneState }) {
  const { holding, caught } = state.you
  const done = state.cue.sub === 'done'
  // After a throw the phone says "Phew!" straight away, without waiting to hear the bug has landed.
  const [phew, setPhew] = useState<{ until: number; confirmed: boolean } | null>(null)
  const wasHolding = useRef(false)

  useEffect(() => {
    if (holding && !wasHolding.current) buzz([70, 40, 140])
    wasHolding.current = holding
    if (!phew) return
    if (!holding && !phew.confirmed) setPhew({ ...phew, confirmed: true })
    // The old bug left and a new one arrived inside the "Phew!" moment.
    if (holding && phew.confirmed) setPhew(null)
  }, [state])

  useEffect(() => {
    if (!phew) return
    const timer = setTimeout(() => setPhew(null), Math.max(0, phew.until - Date.now()))
    return () => clearTimeout(timer)
  }, [phew?.until])

  useEffect(() => {
    if (done && caught) buzz([200, 80, 200, 80, 400])
  }, [done, caught])

  if (done) {
    return caught ? (
      <main class="view center caught" key="caught">
        <div class="bug-big">
          <Bug />
        </div>
        <h1 class="shout">
          <span>YOU HAVE</span>
          <span>THE BUG!</span>
        </h1>
        <p class="lead">Stand up!</p>
      </main>
    ) : (
      <main class="view center safe" key="safe">
        <div class="seal">
          <Check />
        </div>
        <h1 class="shout">Safe!</h1>
      </main>
    )
  }

  if (phew) {
    return (
      <main class="view center phew" key="phew">
        <div class="fling">
          <Bug />
        </div>
        <h1 class="shout">Phew!</h1>
      </main>
    )
  }

  if (holding) {
    const toss = () => {
      throwBug()
      setPhew({ until: Date.now() + 900, confirmed: false })
    }
    return (
      <main class="view center holding" key="holding" onPointerDown={toss}>
        <div class="shake">
          <div class="bug-big">
            <Bug />
          </div>
          <h1 class="shout">
            <span>TAP TO</span>
            <span>THROW!</span>
          </h1>
        </div>
      </main>
    )
  }

  return (
    <main class="view center alert" key="alert">
      <i class="radar" />
      <h1 class="breathe">Stay alert…</h1>
    </main>
  )
}

function Interlude() {
  return (
    <main class="view center aura interlude">
      <h1>Watch the stage</h1>
    </main>
  )
}

function Lights({ state }: { state: PhoneState }) {
  const team = state.you.team!
  const sub = state.cue.sub
  // Red lights up first and stays lit when green joins.
  const lit = sub === 'red' ? team === 'red' : sub === 'green' || sub === 'charge'
  if (!lit) return <main class="view black" key="black" />
  if (sub === 'charge') return <TapZone key="charge" kind={`glow charge ${team}`} words={['TAP TO', 'CHARGE!']} idle="" />
  return <main class={`view glow breathe-glow ${team}`} key="glow" />
}

const CONFETTI = Array.from({ length: 30 }, (_, i) => ({
  left: 3 + hash01(i, 1) * 94,
  delay: hash01(i, 2) * 0.9,
  fall: 2.2 + hash01(i, 3) * 1.8,
  turn: (hash01(i, 4) - 0.5) * 900,
  drift: (hash01(i, 5) - 0.5) * 90,
  kind: i % 5,
}))

function Deployed({ taps }: { taps: number }) {
  return (
    <main class="view center deployed">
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
              '--drift': `${c.drift}px`,
            }}
          />
        ))}
      </div>
      <div class="topper">
        <Star />
      </div>
      <p class="mono tag">DEPLOYED.</p>
      <h1 class="shout">
        <span>Merry</span>
        <span>Christmas!</span>
      </h1>
      <p class="lead">
        You tapped <strong class="mono">{taps.toLocaleString('en-US')}</strong> {taps === 1 ? 'time' : 'times'}
      </p>
    </main>
  )
}

export function Stage({ state, welcome }: { state: PhoneState; welcome: Welcome }) {
  const { cue, you } = state
  switch (cue.phase) {
    case 'lobby':
      return <Lobby team={you.team!} />
    case 'warmup':
      return <TapZone key="warmup" kind="aura warmup" words={['TAP!']} idle="anywhere" />
    case 'vote': {
      const bug = welcome.bugs[cue.round!]
      if (!bug) return <Interlude />
      return <Vote key={`vote-${cue.round}`} state={state} bug={bug} total={welcome.bugs.length} />
    }
    case 'escape':
      return <Escape />
    case 'potato':
      return <Potato key={`potato-${cue.round}`} state={state} />
    case 'interlude':
      return <Interlude />
    case 'lights':
      return <Lights state={state} />
    case 'deployed':
      return <Deployed taps={you.taps} />
  }
}

/** Colour for the browser's own chrome, so the address bar joins in where it can. */
export function chromeColor(state: PhoneState | null): string {
  const night = '#060b1a'
  if (!state?.you.team) return night
  const { cue, you } = state
  if (cue.phase === 'lights') {
    const lit = cue.sub === 'red' ? you.team === 'red' : cue.sub === 'green' || cue.sub === 'charge'
    if (!lit) return '#000000'
    return you.team === 'red' ? '#ff1f33' : '#12e163'
  }
  if (cue.phase === 'potato' && cue.sub !== 'done' && you.holding) return '#ff2b3e'
  if (cue.phase === 'potato' && cue.sub === 'done' && you.caught) return '#ff2b3e'
  if (cue.phase === 'deployed') return '#3a2a05'
  return night
}
