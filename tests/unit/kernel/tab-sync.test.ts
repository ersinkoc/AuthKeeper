/**
 * TabSync: the messaging (BroadcastChannel / storage events) and the refresh
 * lock (Web Locks / localStorage lease) behind `syncTabs`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TabSync,
  describeSyncScope,
  LEASE_POLL,
  LEASE_RENEW,
  LEASE_SETTLE,
  LEASE_TTL,
  MAX_LOCK_HOLD,
  type SyncMessage,
  type TabSyncConfig,
} from '../../../src/kernel/tab-sync'
import {
  CookieStorageAdapter,
  WebStorageAdapter,
  createMemoryStorage,
} from '../../../src/plugins/core'
import type { StoredTokens } from '../../../src/types'
import {
  FakeBroadcastChannel,
  FakeLockManager,
  FakeStorage,
  stubSyncGlobals,
  unstubSyncGlobals,
} from '../../fakes/tab-sync'

const stored = (accessToken: string, refreshToken = `r-${accessToken}`): StoredTokens => ({
  accessToken,
  refreshToken,
  tokenType: 'Bearer',
  expiresAt: Date.now() + 3600_000,
  setAt: Date.now(),
  refreshCount: 1,
})

const opened: TabSync[] = []
let store: FakeStorage
beforeEach(() => {
  store = new FakeStorage()
})

function open(overrides: Partial<TabSyncConfig> = {}): {
  sync: TabSync
  received: SyncMessage[]
} {
  const received: SyncMessage[] = []
  const sync = TabSync.open({
    name: 'authkeeper:tokens',
    localStorage: store.asStorage(),
    messagesInStorage: true,
    onMessage: (message) => received.push(message),
    ...overrides,
  })
  if (!sync) throw new Error('not opened')
  opened.push(sync)
  return { sync, received }
}

const CHANNEL = 'authkeeper-sync:authkeeper:tokens'

const message = (overrides: Partial<SyncMessage> = {}): SyncMessage => ({
  v: 1,
  source: 'other',
  seq: 1,
  gen: Date.now() + 1000,
  action: 'logout',
  tokens: null,
  ...overrides,
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  opened.splice(0).forEach((sync) => sync.close())
  vi.restoreAllMocks()
  unstubSyncGlobals()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
})

describe('describeSyncScope()', () => {
  it('is null without storage, for memory and sessionStorage, and outside browsers', () => {
    expect(describeSyncScope(null)).toBeNull()
    expect(describeSyncScope(undefined)).toBeNull()
    expect(describeSyncScope({ adapter: createMemoryStorage(), key: 'tokens' })).toBeNull()
    expect(
      describeSyncScope({ adapter: new WebStorageAdapter(sessionStorage), key: 'tokens' }),
    ).toBeNull()

    vi.stubGlobal('window', undefined)
    expect(
      describeSyncScope({ adapter: new WebStorageAdapter(localStorage), key: 'tokens' }),
    ).toBeNull()
  })

  it('names the scope after the storage prefix and key', () => {
    expect(
      describeSyncScope({
        adapter: new WebStorageAdapter(localStorage, { prefix: 'app:' }),
        key: 'tokens',
      }),
    ).toEqual({ name: 'app:tokens', localStorage, messagesInStorage: true })
    expect(describeSyncScope({ adapter: new CookieStorageAdapter(), key: 'tokens' })).toEqual({
      name: 'authkeeper_tokens',
      localStorage,
      messagesInStorage: false,
    })
    const custom = { get: () => null, set() {}, remove() {}, clear() {} }
    expect(describeSyncScope({ adapter: custom, key: 'session' })).toEqual({
      name: 'session',
      localStorage,
      messagesInStorage: false,
    })
  })

  it('works without a usable localStorage (custom storage only)', () => {
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    const custom = { get: () => null, set() {}, remove() {}, clear() {} }
    expect(describeSyncScope({ adapter: custom, key: 'tokens' })).toEqual({
      name: 'tokens',
      localStorage: null,
      messagesInStorage: false,
    })
    // a WebStorageAdapter over a storage that is not this window's localStorage
    expect(
      describeSyncScope({ adapter: new WebStorageAdapter(sessionStorage), key: 'tokens' }),
    ).toBeNull()
    spy.mockRestore()
  })
})

describe('BroadcastChannel transport', () => {
  beforeEach(() => stubSyncGlobals({}))

  it('delivers messages to the other instances, never to the sender', async () => {
    const a = open()
    const b = open()
    const tokens = stored('a1')
    a.sync.publish('login', tokens)
    await flush()
    expect(a.received).toEqual([])
    expect(b.received).toEqual([
      expect.objectContaining({ source: a.sync.id, seq: 1, action: 'login', tokens }),
    ])
    expect(a.sync.id).not.toBe(b.sync.id)

    // Its own message coming back (another instance relaying it) is ignored
    FakeBroadcastChannel.deliver(CHANNEL, FakeBroadcastChannel.posted[0])
    expect(a.received).toEqual([])
  })

  it('ignores repeated and reordered messages of a sender', () => {
    const { received } = open()
    FakeBroadcastChannel.deliver(CHANNEL, message({ seq: 2, gen: 2e15 }))
    FakeBroadcastChannel.deliver(CHANNEL, message({ seq: 2, gen: 3e15 }))
    FakeBroadcastChannel.deliver(CHANNEL, message({ seq: 1, gen: 4e15 }))
    expect(received.map((m) => m.seq)).toEqual([2])
  })

  it('ignores messages about a state older than the one it has', () => {
    const { sync, received } = open()
    sync.publish('login', stored('mine'))
    const gen = FakeBroadcastChannel.posted[0] as SyncMessage

    FakeBroadcastChannel.deliver(CHANNEL, message({ seq: 1, gen: gen.gen - 1 }))
    expect(received).toEqual([])

    // Same generation: the larger instance id wins (every tab decides alike)
    FakeBroadcastChannel.deliver(
      CHANNEL,
      message({ source: sync.id.slice(0, -1), seq: 1, gen: gen.gen }),
    )
    expect(received).toEqual([])
    FakeBroadcastChannel.deliver(CHANNEL, message({ source: `${sync.id}~`, seq: 1, gen: gen.gen }))
    expect(received).toHaveLength(1)

    // A local change that is not published (touch) makes older messages stale too
    sync.touch()
    FakeBroadcastChannel.deliver(CHANNEL, message({ source: 'x', seq: 1, gen: gen.gen + 0.5 }))
    expect(received).toHaveLength(1)
  })

  it('ignores malformed messages', () => {
    const { received } = open()
    for (const data of [
      null,
      'logout',
      message({ v: 2 as 1 }),
      message({ source: 1 as unknown as string }),
      message({ seq: '1' as unknown as number }),
      message({ gen: null as unknown as number }),
      message({ action: 1 as unknown as 'login' }),
      message({ action: 'other' as 'login' }),
      message({ action: 'login', tokens: null }),
      message({ action: 'refresh', tokens: { accessToken: '' } as StoredTokens }),
      message({ action: 'logout', tokens: stored('x') }),
    ]) {
      FakeBroadcastChannel.deliver(CHANNEL, data)
    }
    expect(received).toEqual([])
  })

  it('keeps apps with other storage names apart', async () => {
    const a = open()
    const b = open({ name: 'other:tokens' })
    a.sync.publish('logout', null)
    await flush()
    expect(b.received).toEqual([])
  })

  it('close() closes the channel; later messages and publishes are dropped', async () => {
    const a = open()
    const b = open()
    b.sync.close()
    b.sync.close() // idempotent
    expect(FakeBroadcastChannel.channels.size).toBe(1)
    a.sync.publish('logout', null)
    await flush()
    expect(b.received).toEqual([])

    b.sync.publish('logout', null)
    expect(FakeBroadcastChannel.posted).toHaveLength(1)
  })

  it('a failing postMessage is ignored', () => {
    const { sync } = open()
    vi.spyOn(FakeBroadcastChannel.prototype, 'postMessage').mockImplementation(() => {
      throw new Error('DataCloneError')
    })
    expect(() => sync.publish('logout', null)).not.toThrow()
  })
})

describe('storage event transport (no BroadcastChannel)', () => {
  beforeEach(() => stubSyncGlobals({ channel: false }))

  const storageEvent = (key: string | null, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }))

  it('writes the message to localStorage and removes it at once', () => {
    const { sync } = open()
    sync.publish('login', stored('a1'))
    expect(store.writes).toEqual([
      [CHANNEL, expect.stringContaining('"action":"login"')],
      [CHANNEL, null],
    ])
  })

  it('receives messages from storage events of its key', () => {
    const { received } = open()
    storageEvent('other', JSON.stringify(message()))
    storageEvent(CHANNEL, null)
    storageEvent(CHANNEL, '{not json')
    expect(received).toEqual([])
    // One message object: message() stamps `gen` from Date.now(), which can tick between calls
    const sent = message()
    storageEvent(CHANNEL, JSON.stringify(sent))
    expect(received).toEqual([sent])
  })

  it('close() removes the listener', () => {
    const { sync, received } = open()
    sync.close()
    storageEvent(CHANNEL, JSON.stringify(message()))
    expect(received).toEqual([])
  })

  it('a failing storage write is ignored', () => {
    const { sync } = open()
    store.failSet = true
    expect(() => sync.publish('logout', null)).not.toThrow()
  })

  it('is used when BroadcastChannel cannot be created', () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('denied', 'SecurityError')
        }
      },
    )
    const { sync } = open()
    sync.publish('logout', null)
    expect(store.writes).toHaveLength(2)
  })

  it('is not opened when the tokens are not in localStorage, or there is none', () => {
    const config = { name: 'x', onMessage() {} }
    expect(
      TabSync.open({ ...config, localStorage: store.asStorage(), messagesInStorage: false }),
    ).toBeNull()
    expect(TabSync.open({ ...config, localStorage: null, messagesInStorage: true })).toBeNull()
  })
})

describe('exclusive() with Web Locks', () => {
  let locks: FakeLockManager
  beforeEach(() => {
    locks = new FakeLockManager()
    stubSyncGlobals({ locks })
  })

  it('runs the tasks of all instances one at a time', async () => {
    const a = open()
    const b = open()
    const order: string[] = []
    const task = (name: string) => async () => {
      order.push(`${name} start`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(`${name} end`)
      return name
    }
    await expect(
      Promise.all([a.sync.exclusive(task('a')), b.sync.exclusive(task('b'))]),
    ).resolves.toEqual(['a', 'b'])
    expect(order).toEqual(['a start', 'a end', 'b start', 'b end'])
    expect(locks.held.size).toBe(0)
  })

  it('passes the task rejection on and releases the lock', async () => {
    const { sync } = open()
    await expect(sync.exclusive(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(locks.held.size).toBe(0)
  })

  it('close() gives up a queued request and releases a held lock', async () => {
    const a = open()
    const b = open()
    let finish!: (value: string) => void
    const first = a.sync.exclusive(() => new Promise<string>((resolve) => (finish = resolve)))
    await flush()
    const second = b.sync.exclusive(() => Promise.resolve('b'))
    b.sync.close()
    await expect(second).rejects.toMatchObject({
      code: 'REFRESH_FAILED',
      context: { superseded: true },
    })

    a.sync.close()
    await flush()
    expect(locks.held.size).toBe(0) // released while the task still runs
    finish('a')
    await expect(first).resolves.toBe('a')
    // closed: no lock is requested any more
    await expect(a.sync.exclusive(() => Promise.resolve(1))).rejects.toMatchObject({
      context: { superseded: true },
    })
  })

  it('releases the lock after MAX_LOCK_HOLD even if the task never settles', async () => {
    vi.useFakeTimers()
    const a = open()
    const b = open()
    void a.sync.exclusive(() => new Promise(() => {}))
    const second = b.sync.exclusive(() => Promise.resolve('b'))
    await vi.advanceTimersByTimeAsync(MAX_LOCK_HOLD - 10)
    expect(locks.held.size).toBe(1)
    await vi.advanceTimersByTimeAsync(20)
    await expect(second).resolves.toBe('b')
  })

  it('runs the task unlocked when the lock manager fails', async () => {
    vi.spyOn(locks, 'request').mockRejectedValue(new DOMException('denied', 'SecurityError'))
    const { sync } = open()
    await expect(sync.exclusive(() => Promise.resolve('ran'))).resolves.toBe('ran')
  })

  it('does not run the task twice when the lock manager rejects after running it', async () => {
    const task = vi.fn(() => Promise.resolve('once'))
    vi.spyOn(locks, 'request').mockImplementation(
      async (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
        await callback()
        throw new Error('late failure')
      },
    )
    const { sync } = open()
    await expect(sync.exclusive(task)).resolves.toBe('once')
    await flush()
    expect(task).toHaveBeenCalledTimes(1)
  })
})

describe('exclusive() with the localStorage lease', () => {
  beforeEach(() => {
    stubSyncGlobals({ locks: null })
    vi.useFakeTimers()
  })

  const LEASE = `${CHANNEL}:lease`

  it('takes the lease, renews it while held and removes it after', async () => {
    const { sync } = open()
    let finish!: () => void
    const done = sync.exclusive(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    const lease = JSON.parse(store.getItem(LEASE)!) as { owner: string; expires: number }
    expect(lease.owner.startsWith(sync.id)).toBe(true)
    await vi.advanceTimersByTimeAsync(LEASE_RENEW)
    expect(JSON.parse(store.getItem(LEASE)!).expires).toBeGreaterThan(lease.expires)
    finish()
    await done
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getItem(LEASE)).toBeNull()
  })

  it('waits while another tab holds a live lease, and takes an expired one', async () => {
    store.items.set(LEASE, JSON.stringify({ owner: 'other', expires: Date.now() + LEASE_TTL }))
    const { sync } = open()
    const task = vi.fn(() => Promise.resolve('mine'))
    const done = sync.exclusive(task)
    await vi.advanceTimersByTimeAsync(LEASE_TTL - LEASE_POLL)
    expect(task).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(LEASE_POLL * 2 + LEASE_SETTLE)
    await expect(done).resolves.toBe('mine')
  })

  it('waits for the lease the other tab released', async () => {
    const a = open()
    const b = open()
    let finish!: () => void
    const first = a.sync.exclusive(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    const task = vi.fn(() => Promise.resolve('b'))
    const second = b.sync.exclusive(task)
    await vi.advanceTimersByTimeAsync(LEASE_POLL * 3)
    expect(task).not.toHaveBeenCalled()
    finish()
    await first
    await vi.advanceTimersByTimeAsync(LEASE_POLL + LEASE_SETTLE)
    await expect(second).resolves.toBe('b')
  })

  it('backs off when another tab overwrote its claim', async () => {
    const { sync } = open()
    const task = vi.fn(() => Promise.resolve('mine'))
    const done = sync.exclusive(task)
    // Another tab claims the lease during the settle time
    store.items.set(LEASE, JSON.stringify({ owner: 'other', expires: Date.now() + 100 }))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    expect(task).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    await expect(done).resolves.toBe('mine')
  })

  it('ignores a malformed lease', async () => {
    store.items.set(LEASE, '{"owner":1}')
    const { sync } = open()
    const done = sync.exclusive(() => Promise.resolve('ok'))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    await expect(done).resolves.toBe('ok')
    store.items.set(LEASE, 'not json')
    const again = sync.exclusive(() => Promise.resolve('again'))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    await expect(again).resolves.toBe('again')
  })

  it('close() while waiting rejects; close() while claiming rejects; close() while holding releases', async () => {
    store.items.set(LEASE, JSON.stringify({ owner: 'other', expires: Date.now() + LEASE_TTL }))
    const a = open()
    const waiting = a.sync.exclusive(() => Promise.resolve(1))
    a.sync.close()
    await expect(waiting).rejects.toMatchObject({ context: { superseded: true } })

    store.items.delete(LEASE)
    const b = open()
    const claiming = b.sync.exclusive(() => Promise.resolve(1))
    b.sync.close()
    await expect(claiming).rejects.toMatchObject({ context: { superseded: true } })

    const c = open()
    const holding = c.sync.exclusive(() => new Promise(() => {}))
    void holding
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    expect(store.getItem(LEASE)).not.toBeNull()
    c.sync.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getItem(LEASE)).toBeNull()
  })

  it('runs unlocked when storage refuses the lease; storage failures while held are ignored', async () => {
    const { sync } = open()
    store.failSet = true
    await expect(sync.exclusive(() => Promise.resolve('unlocked'))).resolves.toBe('unlocked')
    store.failSet = false

    let finish!: () => void
    const done = sync.exclusive(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.advanceTimersByTimeAsync(LEASE_SETTLE)
    store.failSet = true
    store.failRemove = true
    await vi.advanceTimersByTimeAsync(LEASE_RENEW)
    finish()
    await expect(done).resolves.toBeUndefined()
  })

  it('uses no lock manager outside a window navigator', async () => {
    vi.stubGlobal('navigator', undefined)
    const { sync } = open({ localStorage: null })
    await expect(sync.exclusive(() => Promise.resolve('direct'))).resolves.toBe('direct')
  })

  it('runs the task directly without lock manager and localStorage', async () => {
    const { sync } = open({ localStorage: null })
    await expect(sync.exclusive(() => Promise.resolve('direct'))).resolves.toBe('direct')
  })
})
