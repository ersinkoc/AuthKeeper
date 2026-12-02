<script>
  // Shows the auth and user stores of the Svelte adapter (legacy `$store` syntax)
  export let auth
  export let user
</script>

<p data-testid="svelte-state">{$auth.isAuthenticated ? `signed in as ${$user?.sub}` : 'signed out'}</p>
