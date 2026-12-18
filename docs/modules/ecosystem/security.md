# MCP Security Model

Only start trusted local services. MCP children run with the current user's OS privileges. Yachiyo Luna provides application-level permissions. The launch confirmation shows the absolute executable, arguments, working directory, and environment variable names. Keep credentials in the encrypted environment field. Arguments are visible in the management page and may be visible to the OS.

Gateway uses the existing loopback and same-origin gate for management. Model tools have no configuration or process-launch controls. The launch nonce binds the saved configuration and fingerprints its executable and identifiable file arguments. The fingerprint does not attest dependencies.

All discovered tools start disabled. Each MCP step requires a single-use Agent approval bound to task, arguments, target tool, risk level, server identity, schema, permission revision, connection generation and expiry. The existing checkpoint consumes authorization before dispatch. Disconnects and schema changes invalidate earlier grants. Uncertain outcomes cannot be replayed automatically.

Audit rows store IDs, field counts, status and timing. Task details and environment values use the existing secure storage codec. External text is displayed as data and is excluded from memory extraction.
