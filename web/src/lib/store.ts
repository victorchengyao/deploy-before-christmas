import { h, render, type ComponentType } from 'preact'
import { useEffect, useReducer } from 'preact/hooks'

/** A tiny observable value, shared between the socket handlers and the UI. */
export interface Store<T> {
  get(): T
  set(patch: Partial<T>): void
  subscribe(listener: () => void): () => void
}

export function createStore<T extends object>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(patch) {
      value = { ...value, ...patch }
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

/**
 * Draws `App` with the store's value as props, and again on every change.
 *
 * The subscription exists before anything is rendered, so a message that
 * arrives in the first milliseconds can never be missed. (Subscribing from
 * inside a component leaves a gap between its first render and its effect.)
 */
export function mount<T extends object>(store: Store<T>, App: ComponentType<T>, root: Element): void {
  const draw = () => render(h(App as ComponentType<object>, store.get()), root)
  store.subscribe(draw)
  root.textContent = ''
  draw()
}

/** Re-renders the calling component about `hz` times a second while mounted. */
export function useTicker(hz = 10): void {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(() => rerender(0), 1000 / hz)
    return () => clearInterval(timer)
  }, [hz])
}
