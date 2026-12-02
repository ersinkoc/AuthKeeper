/**
 * Tab Sync
 *
 * Cross-tab messaging and the cross-tab refresh lock behind `syncTabs`.
 *
 * - Messages go over a BroadcastChannel, or, where there is none and the
 *   tokens are kept in localStorage, through `storage` events on a localStorage
 *   key of their own (written and removed at once).
 * - Each message carries the sending instance's id and a sequence number
 *   (an instance ignores its own messages and repeated / reordered ones) and
 *   the generation of the session state it describes (a timestamp, ties broken
 *   by instance id): a message older than the state an instance already has is
 *   ignored.
 * - The refresh lock is a Web Lock (`navigator.locks`) where available, else a
 *   lease with an expiry in localStorage, else none.
 */

import { AuthError, type StorageAdapter, type StoredTokens } from '../types'
import { isStoredTokens } from '../plugins/core/stored-tokens'
import { MemoryStorageAdapter } from '../plugins/core/storage-memory'
import { CookieStorageAdapter, WebStorageAdapter } from '../plugins/core/storage-web'

/** What a sync message reports */
export type SyncAction = 'login' | 'refresh' | 'logout'

/** A message between the instances (tabs) of one app */
export interface SyncMessage {
  v: 1
  /** Id of the sending instance */
  source: string
  /** Per-sender sequence number (strictly increasing) */
  seq: number
  /** Generation of the session state (ms timestamp) */
  gen: number
  action: SyncAction
  /** The session after a login / refresh (null for a logout) */
  tokens: StoredTokens | null
}

/** Where the tabs of one app meet */
export interface SyncScope {
  /** Shared by the tabs of one app (storage prefix + key) */
  name: string
  /** localStorage for the lease lock (and messages, see below); null if unusable */
  localStorage: Storage | null
  /**
   * Messages may go through localStorage when there is no BroadcastChannel
   * (only when the tokens are kept there anyway)
   */
  messagesInStorage: boolean
}

export interface TabSyncConfig extends SyncScope {
  onMessage(message: SyncMessage): void
}

/** Lease lock: lifetime, renewal while held, polling while waiting, settle time of a claim */
export const LEASE_TTL = 5000
export const LEASE_RENEW = 1500
export const LEASE_POLL = 50
export const LEASE_SETTLE = 25
/** Longest time a refresh holds the lock (a refresh function that never settles must not block every tab) */
export const MAX_LOCK_HOLD = 30_000

const ACTIONS: readonly string[] = ['login', 'refresh', 'logout']

/**
 * The sync scope of a token storage: null for storage no other tab sees
 * (memory, sessionStorage, the memory fallback of unavailable storage) or
 * outside a browser.
 */
export function describeSyncScope(
  storage: { adapter: StorageAdapter; key: string } | null | undefined,
): SyncScope | null {
  if (!storage || typeof window === 'undefined') return null
  const { adapter, key } = storage
  if (adapter instanceof MemoryStorageAdapter) return null

  const localStorage = getLocalStorage()
  if (adapter instanceof WebStorageAdapter) {
    // sessionStorage is per tab
    if (localStorage === null || adapter.storage !== localStorage) return null
    return { name: adapter.prefix + key, localStorage, messagesInStorage: true }
  }

  const prefix = adapter instanceof CookieStorageAdapter ? adapter.prefix : ''
  return { name: prefix + key, localStorage, messagesInStorage: false }
}

function getLocalStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    // Accessing window.localStorage throws when storage is disabled
    return null
  }
}

function closedError(): AuthError {
  return new AuthError('REFRESH_FAILED', 'AuthKeeper was destroyed while refreshing', {
    context: { superseded: true },
  })
}

function isSyncMessage(value: unknown): value is SyncMessage {
  if (value === null || typeof value !== 'object') return false
  const m = value as Record<string, unknown>
  return (
    m['v'] === 1 &&
    typeof m['source'] === 'string' &&
    typeof m['seq'] === 'number' &&
    typeof m['gen'] === 'number' &&
    typeof m['action'] === 'string' &&
    ACTIONS.includes(m['action']) &&
    (m['action'] === 'logout' ? m['tokens'] === null : isStoredTokens(m['tokens']))
  )
}

interface Lease {
  owner: string
  expires: number
}

function readLease(storage: Storage, key: string): Lease | null {
  try {
    const lease = JSON.parse(storage.getItem(key) ?? 'null') as Partial<Lease> | null
    return lease && typeof lease.owner === 'string' && typeof lease.expires === 'number'
      ? (lease as Lease)
      : null
  } catch {
    return null
  }
}

/**
 * The messaging and locking of one AuthKeeper instance
 */
export class TabSync {
  /** Id of this instance (a tab may hold several instances; each syncs on its own) */
  readonly id: string
  private readonly config: TabSyncConfig
  private readonly key: string
  private seq = 0
  private gen = 0
  private genSource = ''
  private lastSeq = new Map<string, number>()
  private channel: BroadcastChannel | null = null
  private storageListener: ((event: StorageEvent) => void) | null = null
  private closed = false
  /** Run by close(): end waits, abort lock requests, release held locks */
  private closeHandlers = new Set<() => void>()
  private leaseSerial = 0

  /**
   * Start syncing; null when there is no way to reach the other tabs
   * (no BroadcastChannel and no storage transport)
   */
  static open(config: TabSyncConfig): TabSync | null {
    const sync = new TabSync(config)
    return sync.connect() ? sync : null
  }

  private constructor(config: TabSyncConfig) {
    this.config = config
    this.key = `authkeeper-sync:${config.name}`
    this.id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }

  private connect(): boolean {
    const Channel = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel
    if (typeof Channel === 'function') {
      try {
        this.channel = new Channel(this.key)
        this.channel.onmessage = (event: MessageEvent) => this.receive(event.data)
        return true
      } catch {
        // Not allowed here (e.g. an opaque origin): try storage events
      }
    }

    const storage = this.config.localStorage
    if (!this.config.messagesInStorage || !storage) return false
    this.storageListener = (event: StorageEvent) => {
      if (event.key !== this.key || event.newValue === null) return
      let data: unknown
      try {
        data = JSON.parse(event.newValue)
      } catch {
        return
      }
      this.receive(data)
    }
    window.addEventListener('storage', this.storageListener)
    return true
  }

  /** Tell the other tabs about a change made in this one */
  publish(action: SyncAction, tokens: StoredTokens | null): void {
    if (this.closed) return
    this.touch()
    const message: SyncMessage = {
      v: 1,
      source: this.id,
      seq: ++this.seq,
      gen: this.gen,
      action,
      tokens,
    }

    try {
      if (this.channel) {
        this.channel.postMessage(message)
      } else {
        // The storage event carries the value; removing it right away keeps
        // no copy of the message (or the tokens it carries) behind
        const storage = this.config.localStorage!
        storage.setItem(this.key, JSON.stringify(message))
        storage.removeItem(this.key)
      }
    } catch {
      // Delivery is best effort (e.g. full storage): the tabs stay as they are
    }
  }

  /** A change made in this tab that the others are not told about (local logout) */
  touch(): void {
    this.gen = Math.max(Date.now(), this.gen + 1)
    this.genSource = this.id
  }

  private receive(data: unknown): void {
    if (this.closed || !isSyncMessage(data) || data.source === this.id) return

    // Repeated or reordered message of that sender
    if (data.seq <= (this.lastSeq.get(data.source) ?? 0)) return
    this.lastSeq.set(data.source, data.seq)

    // Older than the state this tab has
    if (data.gen < this.gen || (data.gen === this.gen && data.source <= this.genSource)) return
    this.gen = data.gen
    this.genSource = data.source

    this.config.onMessage(data)
  }

  /**
   * Run `task` while holding the refresh lock of this app (one tab at a
   * time). Without a lock mechanism, or when the lock cannot be taken, the
   * task runs right away. Rejects (superseded) when the instance is closed
   * while waiting for the lock.
   */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let started = false
      const run = (): Promise<void> => {
        started = true
        const work = task()
        work.then(resolve, reject)
        return this.hold(work)
      }

      this.acquire(run).catch(() => {
        if (started) return
        if (this.closed) {
          reject(closedError())
        } else {
          // No lock to be had (e.g. storage refused the lease): run unlocked
          void run()
        }
      })
    })
  }

  /** Settles when the lock is to be released: work done, held too long, or closed */
  private hold(work: Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.closeHandlers.delete(done)
        resolve()
      }
      const timer = setTimeout(done, MAX_LOCK_HOLD)
      this.closeHandlers.add(done)
      work.then(done, done)
    })
  }

  private acquire(run: () => Promise<void>): Promise<unknown> {
    if (this.closed) return Promise.reject(closedError())

    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    if (locks && typeof locks.request === 'function') {
      const controller = new AbortController()
      const abort = (): void => controller.abort()
      this.closeHandlers.add(abort)
      return locks
        .request(`${this.key}:refresh`, { signal: controller.signal }, () => {
          this.closeHandlers.delete(abort)
          return run()
        })
        .finally(() => this.closeHandlers.delete(abort))
    }

    const storage = this.config.localStorage
    return storage ? this.lease(storage, run) : run()
  }

  /** The localStorage lease lock */
  private async lease(storage: Storage, run: () => Promise<void>): Promise<void> {
    const key = `${this.key}:lease`
    const owner = `${this.id}:${++this.leaseSerial}`
    const write = (): void => {
      storage.setItem(key, JSON.stringify({ owner, expires: Date.now() + LEASE_TTL }))
    }
    const release = (): void => {
      try {
        if (readLease(storage, key)?.owner === owner) storage.removeItem(key)
      } catch {
        // Expires on its own
      }
    }

    for (;;) {
      const current = readLease(storage, key)
      const free = current === null || current.expires <= Date.now()
      if (free) {
        write()
        // Another tab may have claimed it at the same time: the last write wins
      }
      await this.wait(free ? LEASE_SETTLE : LEASE_POLL)
      if (this.closed) {
        release()
        throw closedError()
      }
      if (free && readLease(storage, key)?.owner === owner) break
    }

    const renew = setInterval(() => {
      try {
        write()
      } catch {
        // The lease then expires: another tab may refresh after LEASE_TTL
      }
    }, LEASE_RENEW)
    try {
      await run()
    } finally {
      clearInterval(renew)
      release()
    }
  }

  /** Resolves after `ms`, or at once when closed */
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.closeHandlers.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.closeHandlers.add(done)
    })
  }

  /** Stop syncing: close the channel, remove the listener, release / give up locks */
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.channel) {
      this.channel.onmessage = null
      this.channel.close()
      this.channel = null
    }
    if (this.storageListener) {
      window.removeEventListener('storage', this.storageListener)
      this.storageListener = null
    }
    Array.from(this.closeHandlers).forEach((handler) => handler())
    this.closeHandlers.clear()
  }
}
