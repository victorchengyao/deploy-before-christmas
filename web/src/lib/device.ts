import type { Team } from '../../../shared/protocol.ts'

/**
 * This phone's identity. It lives in localStorage so a refresh or a dropped
 * connection comes back as the same device on the same team.
 * Everything falls back to memory when storage is unavailable (private mode).
 */

const ID_KEY = 'dbc.device'
const TEAM_KEY = 'dbc.team'
const VALID_ID = /^[A-Za-z0-9_-]{8,64}$/

const memory = new Map<string, string>()

function read(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null
  } catch {
    return memory.get(key) ?? null
  }
}

function write(key: string, value: string): void {
  memory.set(key, value)
  try {
    localStorage.setItem(key, value)
  } catch {
    // Kept in memory only.
  }
}

function randomId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function deviceId(): string {
  let id = read(ID_KEY)
  if (!id || !VALID_ID.test(id)) {
    id = randomId()
    write(ID_KEY, id)
  }
  return id
}

export function storedTeam(): Team | null {
  const team = read(TEAM_KEY)
  return team === 'red' || team === 'green' ? team : null
}

export function storeTeam(team: Team): void {
  write(TEAM_KEY, team)
}
