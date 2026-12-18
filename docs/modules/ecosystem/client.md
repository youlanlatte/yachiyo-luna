# MCP Client

Gateway owns one child per configured MCP service. The MCP 2025-06-18 client exchanges UTF-8 newline-delimited JSON-RPC over stdio. It validates initialization and tool capabilities, follows bounded tool list pages, and matches responses by ID. Stderr is drained separately. A different transport can implement the same message and lifecycle interface. [Transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) · [Lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)

Calls support timeouts, cancellation and numeric progress. Text and structured results are bounded. Resource links, embedded resources, audio and images are reported as unsupported. Late replies are ignored. A process may continue an operation after cancellation, so Agent preserves uncertain outcomes. [Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) · [Cancellation](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/cancellation)

Run the desktop smoke from the repository with `YACHIYO_TEST_NODE` pointing to the local Node executable and `YACHIYO_ECOSYSTEM_SMOKE_HOME` pointing to a new dedicated profile. Use `npm run desktop:smoke:ecosystem`. Run again with the same profile and `YACHIYO_ECOSYSTEM_PHASE=restart` to check recovery. The script writes a JSON result for each run.
