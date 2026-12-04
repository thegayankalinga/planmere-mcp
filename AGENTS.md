# AGENTS.md - planmere-mcp

Local MCP program for Planmere (spec-mcp.md). Talks MCP over stdio to the user's AI app and HTTPS to /mcp/v1/* with the user's MCP key.

## Read order
1. This file. 2. The plan `00-plan.md` and the one stage file in /Users/gayan/Developer/project_tracker/implementation_prompts/mcp/<NN>-<block>/. 3. Contract ops with ../project-tracker-contract/tools/op.sh <operationId> (never read openapi.yaml in full).

## Rules
1. One stage per run; multi-stage runs use one fresh subagent per stage (same as the web AGENTS.md rule 1a and 1b).
2. Never invent behaviour, fields, codes or limits; stop and ask (spec and contract are the only sources).
3. The key and the CF Access secret are never written to stdout, logs, errors, files or test snapshots. stdout is only the MCP channel.
4. No new package beyond the plan. Pin exact versions.
5. TypeScript strict, ESM, no any, max 300 lines per file (330 accepted), one module per file, minimal comments (spec ID only).
6. Tests first, names start with the spec ID. Gate: ./scripts/check.sh.
7. Git: work on develop; commit once on a clean gate as thegayankalinga (24629113+thegayankalinga@users.noreply.github.com); no AI names, no Co-Authored-By; never push, tag or change the version.
8. Report: /Users/gayan/Developer/project_tracker/implementation_reports/mcp/<stage-id>-<short-name>.md from _template.md; set the stage to "Built (<commit>)" and add a Run log row.
9. Plain hyphen only in user-facing text; product name "Planmere".
