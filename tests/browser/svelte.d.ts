// Svelte components of the browser tests (compiled by vitest.config.browser.mts)
declare module '*.svelte' {
  import type { Component } from 'svelte'
  const component: Component<Record<string, unknown>>
  export default component
}
