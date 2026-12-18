# Workflow Templates

Workflow templates can reuse successful Agent plans or be created directly. Each stores a version, input schema, tool schema fingerprints, permissions and dependent steps. Steps and example inputs use the existing secure storage codec. Export is explicit because stored argument values are included. Templates contain no temporary grants.

Use a whole argument value such as `{{directory}}` to bind a parameter. Supply example values when saving a parameterized template. The preview validates the expanded plan against current tool schemas and authorized directories. Each run creates a fresh Agent task and requires new plan and step approvals. Execution history refers to task records.
