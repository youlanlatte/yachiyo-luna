# Skill Registry

A Skill is a reusable JSON manifest with an ID, version, instructions, tools and input schema. Create it in the editor or select a local project manifest in the file picker. Review dependencies and enable the manifest after import. Changes to its content require re-enabling it. Edits require the current content hash.

Select the Skill in an Agent task and provide its inputs. Tools are limited to the Skill's declarations and the task's independently selected MCP tools. Skill text is supplied to the planner as untrusted task data. The task records the selected version and hash. Optional recommendations show keyword matches with enabled manifests and leave selection to the user.
