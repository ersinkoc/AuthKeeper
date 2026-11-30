// @vitest-environment node
/**
 * Regression: 401 retry with a Request that carries a body.
 *
 * Runs in the Node environment because happy-dom's Request does not
 * implement the spec rule that a Request body can only be used once
 * (Node/undici and browsers do).
 */

import { vi } from 'vitest'
import { createAuthKeeper } from '../../src/factory'

describe('createFetch() 401 retry (Node fetch semantics)', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

    it('retries a Request with a body (the first attempt consumed it)', async () => {
      const bodies: string[] = []
      let status = 401
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init) // reads (and disturbs) the body like a real fetch
        bodies.push(await req.text())
        const res = new Response(null, { status })
        status = 200
        return res
      }) as unknown as typeof fetch

      const auth = await createAuthKeeper({
        refreshToken: vi.fn().mockResolvedValue({ accessToken: 'new', refreshToken: 'r2', expiresIn: 3600 }),
      })
      auth.setTokens({ accessToken: 'old', refreshToken: 'r1', expiresIn: 3600 })
      const authFetch = auth.createFetch()
      const res = await authFetch(
        new Request('https://api.example.com/x', { method: 'POST', body: 'payload' })
      )
      expect(res.status).toBe(200)
      expect(bodies).toEqual(['payload', 'payload'])
      auth.destroy()
    })

})
