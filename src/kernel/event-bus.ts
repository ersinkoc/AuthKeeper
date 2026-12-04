/**
 * Event Bus
 *
 * Pub/sub event system for kernel and plugins.
 * Type-safe event handling with automatic unsubscribe.
 */

import type { AuthEvent, EventType, EventHandler, Unsubscribe } from '../types'

/** Handler type as stored internally (handlers are keyed by event type) */
type AnyEventHandler = (event: AuthEvent) => void

/**
 * EventBus class for managing event subscriptions and emissions
 */
export class EventBus {
  private handlers: Map<EventType, Set<AnyEventHandler>> = new Map()
  /** Deliveries scheduled by emit() and not run yet (cancelled by clear()) */
  private pending: Set<ReturnType<typeof setTimeout>> = new Set()

  /**
   * Subscribe to an event
   *
   * @param eventType - Type of event to listen for
   * @param handler - Handler function to call when event is emitted
   * @returns Unsubscribe function
   */
  on<E extends EventType>(eventType: E, handler: EventHandler<E>): Unsubscribe {
    // Get or create handler set for this event type
    let handlerSet = this.handlers.get(eventType)
    if (!handlerSet) {
      handlerSet = new Set()
      this.handlers.set(eventType, handlerSet)
    }

    handlerSet.add(handler as AnyEventHandler)

    // Return unsubscribe function
    return () => this.off(eventType, handler)
  }

  /**
   * Unsubscribe from an event
   *
   * @param eventType - Type of event to stop listening for
   * @param handler - Handler function to remove
   */
  off<E extends EventType>(eventType: E, handler: EventHandler<E>): void {
    const handlerSet = this.handlers.get(eventType)
    if (handlerSet) {
      handlerSet.delete(handler as AnyEventHandler)

      // Clean up empty sets
      if (handlerSet.size === 0) {
        this.handlers.delete(eventType)
      }
    }
  }

  /**
   * Emit an event to all subscribers
   *
   * Handlers are executed asynchronously in the next tick to prevent blocking.
   * The event goes to the handlers subscribed when it is emitted (a handler
   * added later does not receive it) that are still subscribed at delivery.
   *
   * @param event - Event to emit
   */
  emit(event: AuthEvent): void {
    const handlerSet = this.handlers.get(event.type)
    if (!handlerSet || handlerSet.size === 0) {
      return
    }
    const recipients = Array.from(handlerSet)

    // Execute handlers in next tick to prevent blocking
    const timer = setTimeout(() => {
      this.pending.delete(timer)
      recipients.forEach((handler) => {
        // Unsubscribed meanwhile (also by an earlier handler of this event)
        if (this.handlers.get(event.type)?.has(handler) !== true) return
        try {
          const result: unknown = handler(event)
          // An async handler's rejection is logged like a sync throw
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            ;(result as Promise<unknown>).then(undefined, (error: unknown) => {
              console.error(`[AuthKeeper] Error in event handler for ${event.type}:`, error)
            })
          }
        } catch (error) {
          // Log error but don't throw to prevent one handler from breaking others
          console.error(`[AuthKeeper] Error in event handler for ${event.type}:`, error)
        }
      })
    }, 0)
    this.pending.add(timer)
  }

  /**
   * Remove all event handlers and cancel deliveries that have not run yet
   * (no handler runs after the kernel is destroyed)
   */
  clear(): void {
    this.pending.forEach((timer) => clearTimeout(timer))
    this.pending.clear()
    this.handlers.clear()
  }

  /**
   * Get count of handlers for an event type
   *
   * @param eventType - Event type to count handlers for
   * @returns Number of handlers
   */
  getHandlerCount(eventType: EventType): number {
    return this.handlers.get(eventType)?.size || 0
  }

  /**
   * Get all event types that have handlers
   *
   * @returns Array of event types
   */
  getActiveEventTypes(): EventType[] {
    return Array.from(this.handlers.keys())
  }
}
