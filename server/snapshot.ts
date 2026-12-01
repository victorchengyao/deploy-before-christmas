import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Keeps the latest state on disk so a restarted server picks the show up
 * where it was. Writes go to a temporary file first and are renamed into
 * place, so a crash mid-write never leaves a half-written snapshot.
 */
export class SnapshotFile {
  private readonly file: string
  /** Background writes and the final write use different temporary files, so they can never mix. */
  private readonly tmp: string
  private readonly finalTmp: string
  private writing: Promise<void> | null = null
  private queued: string | null = null
  private final: string | null = null

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'snapshot.json')
    this.tmp = join(dir, 'snapshot.json.tmp')
    this.finalTmp = join(dir, 'snapshot.json.final.tmp')
  }

  load(): unknown | null {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      return null
    }
  }

  /** Writes in the background. If a write is in flight, only the newest state is kept for the next one. */
  save(data: unknown): void {
    if (this.final !== null) return
    const json = JSON.stringify(data)
    if (this.writing) {
      this.queued = json
      return
    }
    this.writing = this.write(json)
  }

  /** The last write before shutdown: blocking, and nothing is written after it. */
  finish(data: unknown): void {
    this.final = JSON.stringify(data)
    this.queued = null
    this.writeFinal()
  }

  /** Resolves once no background write is in flight. */
  idle(): Promise<void> {
    return this.writing ?? Promise.resolve()
  }

  private writeFinal(): void {
    try {
      writeFileSync(this.finalTmp, this.final!)
      renameSync(this.finalTmp, this.file)
    } catch (err) {
      console.error('[snapshot] final write failed:', err)
    }
  }

  private async write(first: string): Promise<void> {
    let json: string | null = first
    while (json !== null) {
      try {
        await writeFile(this.tmp, json)
        if (this.final === null) await rename(this.tmp, this.file)
        // The final save happened while this write was under way: make sure it is the one that stays.
        if (this.final !== null) {
          await rm(this.tmp, { force: true })
          this.writeFinal()
        }
      } catch (err) {
        console.error('[snapshot] write failed:', err)
      }
      json = this.queued
      this.queued = null
    }
    this.writing = null
  }
}
