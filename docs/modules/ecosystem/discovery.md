# Tool Discovery

Config v2 shows namespaced tools as `mcp.<server_id>.<tool_name>`, along with server, user-defined category and risk filters, descriptions, schemas and compatibility status. Supported schemas use bounded scalar and collection types, primitive enums and closed objects. Schemas with references, combinators or dynamic properties are incompatible.

Agent tasks expose up to eight selected, enabled MCP tools and at most 24,000 bytes of schema to the planner. A selected Skill further limits the available tools. The planner receives locally generated descriptions and normalized schemas. The existing ToolExecutor runs the approved steps. MCP call counts remain separate from LLM requests and Token Analytics.

MCP tool-list-change notifications clear the previous catalog and rotate the connection generation before rediscovery. Activity WebSocket events carry only metadata.
