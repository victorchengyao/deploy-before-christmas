/**
 * Small drawings shared by the phone and the big screen.
 *
 * Drawn here instead of using emoji or symbol characters, which look
 * different on every phone and are missing from the site's own fonts.
 */

/** The escaped bug: a round beetle, seen from above, head up. */
export function Bug() {
  return (
    <svg class="bug-art" viewBox="0 0 100 100" aria-hidden="true">
      <g class="legs">
        <path d="M30 44 11 31" />
        <path d="M26 60H6" />
        <path d="M31 76 13 90" />
        <path d="M70 44 89 31" />
        <path d="M74 60h20" />
        <path d="M69 76 87 90" />
        <path d="M43 20Q38 7 27 6" />
        <path d="M57 20Q62 7 73 6" />
      </g>
      <circle class="ink" cx="50" cy="29" r="15" />
      <ellipse class="shell" cx="50" cy="61" rx="27" ry="31" />
      <rect class="ink" x="48.5" y="32" width="3" height="60" />
      <circle class="ink" cx="38" cy="52" r="5" />
      <circle class="ink" cx="62" cy="52" r="5" />
      <circle class="ink" cx="36" cy="73" r="4.5" />
      <circle class="ink" cx="64" cy="73" r="4.5" />
      <circle class="eye" cx="44" cy="25" r="4.6" />
      <circle class="eye" cx="56" cy="25" r="4.6" />
      <circle class="ink" cx="44.6" cy="23.8" r="2" />
      <circle class="ink" cx="56.6" cy="23.8" r="2" />
    </svg>
  )
}

export function Check() {
  return (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 12.8 9.4 18 20 6.6"
        fill="none"
        stroke="currentColor"
        stroke-width="3.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}

export function Cross() {
  return (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" />
    </svg>
  )
}

export function Star() {
  return (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 1.6l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.7l-6.4 3.5L7 14.1l-5.3-5 7.2-.9z"
        fill="currentColor"
        stroke="currentColor"
        stroke-width="1.2"
        stroke-linejoin="round"
      />
    </svg>
  )
}

/** Stable pseudo-random number in [0, 1) for a pair of integers. */
export function hash01(a: number, b: number): number {
  let x = Math.imul(a + 1, 374761393) + Math.imul(b + 1, 668265263)
  x = Math.imul(x ^ (x >>> 13), 1274126177)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}
