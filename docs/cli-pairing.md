# Pair CLI and MCP with madarch

Set `MADARCH_PAIRING_APPROVAL` on the server to a randomly generated printable ASCII secret (32–256 characters). Do not pass this secret to OpenBot or put it in a URL. Use HTTPS for a remote server. Enabling pairing protects browser operations with HTTP Basic authentication (username `operator`, password the configured secret). Without the setting, the existing web deployment mode is unchanged and pairing is disabled.

1. With the desired workspace active, run `madarch connect --api-url https://<madarch-host>` under the OS account that will run the MCP process.
2. Open the wiki, sign in as the server operator, go to **Settings → Administration**, and approve the pairing code printed in the terminal. Enter the operator secret only in the browser login prompt.
3. Configure OpenBot's stdio MCP transport: command `/absolute/path/to/madarch`, arguments `["mcp", "--api-url", "https://<madarch-host>"]`, with the same account and config directory as in step 1. Do not include the token in the MCP definition.

The origin order is `--api-url`, `MADARCH_API_URL`, the active profile, then the local server. The token is sent only to the exact paired origin, never via redirects. The active profile is stored with mode `0600` under `$XDG_CONFIG_HOME/madarch/cli-profiles` (by default `~/.config/madarch/cli-profiles`). Grants are limited to selected graph reads and entity operations in the approved workspace, expire after 24 hours, and are invalidated by server restart. Run `madarch connect` again if the token expires or the active workspace changes.
