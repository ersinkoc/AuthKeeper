/**
 * Fakes of the browser APIs behind `syncTabs`: BroadcastChannel (delivery on
 * a later task, to the other channels of the same name) and the Web Locks
 * manager (exclusive locks, granted in request order, abortable while queued).
 */
import { vi } from 'vitest'

export class FakeBroadcastChannel {
  static channels = new Set<FakeBroadcastChannel>()
  static posted: unknown[] = []
  /** Delivery delay (ms) of the messages posted from now on */
  static delay = 0
  onmessage: ((event: MessageEvent) => void) | null = null
  closed = false

  constructor(readonly name: string) {
    FakeBroadcastChannel.channels.add(this)
  }

  postMessage(data: unknown): void {
    if (this.closed) throw new Error('InvalidStateError')
    FakeBroadcastChannel.posted.push(data)
    const copy: unknown = JSON.parse(JSON.stringify(data))
    FakeBroadcastChannel.channels.forEach((channel) => {
      if (channel === this || channel.name !== this.name) return
      setTimeout(() => {
        if (!channel.closed) channel.onmessage?.(new MessageEvent('message', { data: copy }))
      }, FakeBroadcastChannel.delay)
    })
  }

  close(): void {
    this.closed = true
    FakeBroadcastChannel.channels.delete(this)
  }

  /** Deliver `data` to every open channel named `name` */
  static deliver(name: string, data: unknown): void {
    FakeBroadcastChannel.channels.forEach((channel) => {
      if (channel.name === name) channel.onmessage?.(new MessageEvent('message', { data }))
    })
  }

  static reset(): void {
    FakeBroadcastChannel.channels.clear()
    FakeBroadcastChannel.posted = []
    FakeBroadcastChannel.delay = 0
  }
}

interface QueuedRequest {
  callback: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
}

export class FakeLockManager {
  held = new Set<string>()
  queues = new Map<string, QueuedRequest[]>()
  requests = 0

  request(
    name: string,
    options: { signal?: AbortSignal },
    callback: () => Promise<unknown>,
  ): Promise<unknown> {
    this.requests++
    return new Promise((resolve, reject) => {
      const entry: QueuedRequest = { callback, resolve, reject, signal: options.signal }
      const queue = this.queues.get(name) ?? []
      this.queues.set(name, queue)
      queue.push(entry)
      options.signal?.addEventListener('abort', () => {
        const index = queue.indexOf(entry)
        if (index === -1) return
        queue.splice(index, 1)
        reject(new DOMException('aborted', 'AbortError'))
      })
      this.next(name)
    })
  }

  private next(name: string): void {
    if (this.held.has(name)) return
    const entry = this.queues.get(name)?.shift()
    if (!entry) return
    this.held.add(name)
    setTimeout(() => {
      entry
        .callback()
        .then(entry.resolve, entry.reject)
        .finally(() => {
          this.held.delete(name)
          this.next(name)
        })
    }, 0)
  }
}

/** Install the fakes as globals (undone by vi.unstubAllGlobals()) */
export function stubSyncGlobals(options: { channel?: boolean; locks?: FakeLockManager | null }) {
  FakeBroadcastChannel.reset()
  vi.stubGlobal('BroadcastChannel', options.channel === false ? undefined : FakeBroadcastChannel)
  Object.defineProperty(navigator, 'locks', {
    value: options.locks ?? undefined,
    configurable: true,
  })
}

export function unstubSyncGlobals(): void {
  vi.unstubAllGlobals()
  delete (navigator as unknown as Record<string, unknown>)['locks']
  FakeBroadcastChannel.reset()
}

/** A Web Storage stand-in whose writes can be made to fail */
export class FakeStorage {
  items = new Map<string, string>()
  writes: [string, string | null][] = []
  failSet = false
  failRemove = false

  getItem(key: string): string | null {
    return this.items.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    if (this.failSet) throw new DOMException('full', 'QuotaExceededError')
    this.items.set(key, value)
    this.writes.push([key, value])
  }

  removeItem(key: string): void {
    if (this.failRemove) throw new Error('remove failed')
    this.items.delete(key)
    this.writes.push([key, null])
  }

  asStorage(): Storage {
    return this as unknown as Storage
  }
}
