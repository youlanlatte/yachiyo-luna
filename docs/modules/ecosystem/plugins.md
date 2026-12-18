# Plugin Management

A plugin groups configured MCP services and Skills in a versioned local manifest. Config v2 shows its dependencies, tool permissions, running states and last connection errors. Enable the group explicitly after reviewing its members. Each member retains its own settings and approval requirements.

Disabling the group stops its services and prevents its Skills from being used. Disable a group before removing it. Removal leaves former member configurations disabled for individual review. The initial implementation handles declarative manifests without executing installers.
