# @planmere/mcp

Local MCP server (`planmere-mcp`) for Planmere. It connects your AI app to Planmere over stdio using MCP and calls `/mcp/v1/*` over HTTPS with your personal MCP key.

Requires Node.js 24 or newer when run with `npx`.

## Setup

Create an MCP key in Planmere under **Settings > MCP**. Use one of your keys where it says `pmk_your_key`. Lost the key? Make a new one: keys are shown only once.

Never share your key. Treat it like a password, do not commit it to version control, and revoke it in **Settings > MCP** if it is ever exposed.

### Claude Desktop

1. Download the Planmere extension: [Download planmere.mcpb](https://github.com/thegayankalinga/planmere-mcp/releases/latest/download/planmere.mcpb).
2. Open the file. Claude Desktop asks if you want to install it.
3. Paste your key when it asks. It's kept in your computer's keychain.

### Claude Code

1. Run this in your terminal:

```bash
claude mcp add planmere --env PLANMERE_MCP_KEY=pmk_your_key -- npx -y @planmere/mcp
```

2. Start Claude Code. Ask it, for example: "What's due this week in Planmere?"

### Other apps

1. Add this to your app's MCP settings (Cursor, Windsurf and most others):

```json
{
  "mcpServers": {
    "planmere": {
      "command": "npx",
      "args": [
        "-y",
        "@planmere/mcp"
      ],
      "env": {
        "PLANMERE_MCP_KEY": "pmk_your_key"
      }
    }
  }
}
```

2. Restart the app. Requires Node.js 24 or newer.

## Ready-made prompts

Planmere includes four ready-made prompts:

- **What's due this week**
- **Weekly status for a project**
- **What changed since yesterday**
- **Set up Planmere Helper**

## Short answers, detail, and codes

### Short answers by default

Every read and save returns one compact text answer (no duplicate structured JSON and no pretty printing):

- **Lists** start with the count (and pagination cursor when there is more), followed by one ` | ` line per item.
- **Single items** show only non-empty, non-false fields. Notes and descriptions stay complete. Internal fields such as `allowedActions`, record IDs, and versions are left out and noted in the last line.
- **Saves** return one line with the code, new status, and summary of changes (for example, `F-19 | done | 7 tracks done`). Previews (`dryRun`) list each move with old and new dates, plus questions and choices.
- **Nothing is hidden silently.** Cut text states its full length, warnings and errors are always shown in full, and text is never summarised.

### `detail: "full"`

All everyday tools and `run_operation` accept an optional `detail` argument (`"short"` or `"full"`, default `"short"`). Pass `detail: "full"` to receive the complete API response as compact JSON. `find_operations` and `describe_operation` always return compact JSON, and `describe_operation` keeps the full contract schema.

### Codes instead of IDs

Everyday tools accept:

- `workspace`: workspace name or ID
- `project`: project code or ID (for example, `LMN01`)
- `item`: feature or task code or ID (for example, `F-19` or `T-01`, or combined `LMN01-F19`)

The server resolves and caches IDs per MCP key while it runs. If a project code exists in more than one workspace, nothing is changed and the answer names each matching workspace so you can pass `workspace`. Creates that require an ID generate a UUIDv7 when omitted.

### Focused tools

- `get_feature_spec`: accepts optional `part` (`goal`, `criteria`, `requirements`, `references`), `section` (heading name), `number` (when a heading appears more than once), and `find` (text search of at least 3 characters, case-insensitive). With `find`, the answer starts with a one-line feature header (`code | status | name | expected <date>`), then returns up to 5 matching places (at most 1,500 characters) with part, heading breadcrumb, and exact verbatim surrounding lines ready for `change_spec_part`. `find` searches `part` or `goal`, `criteria`, and `requirements`, and cannot be combined with `section`, `number`, or `part: "references"`. Without `section` or `find`, parts over 4,000 characters show their heading outline with sizes and instructions to read one section or the full part.
- `change_spec_part`: replaces exact `old` text with `new` text in one spec part (`goal`, `criteria`, `requirements`). Nothing is saved unless `old` appears exactly once.
- `finish`: marks a feature (with its tracks) or a task done in one call. For a task group with open child tasks, Planmere tells you how many are open and asks you to call `finish` again with `group: true`.
- `what_changed`: lists recent project changes using `since` (date or number of days), newest first, up to 50 entries per page with cursor continuation. Lines are grouped under UTC day headings (`YYYY-MM-DD (UTC)` on the first line, `HH:MM` per row), the actor or MCP key is named once on top when shared (or only where it changes), and same-minute changes to the same item by the same actor are merged onto one line.
- `what_is_next`: returns your next things to do in server order (up to 10 items per call; pass `cursor` for the next page), optionally filtered to one `project`. When nothing is ready now, it reports how many items are waiting.
- `tick_step`: ticks or unticks a `- [ ]` checklist step in a task's notes by 1-based step number or case-insensitive unique text match, returning the updated step count and next open step.
- `create_task_group`: creates a task group and its child tasks in one call, with optional `in_order: true` and `- [ ]` steps in each task's `notes`. Planmere generates all IDs and reuses them on identical retries within 10 minutes after an unclear server or network error.

### Writing a guide

Use `create_task_group` to write a whole guide (a task group and its child tasks) in one call:

- Pass `project`, `name`, optional `notes`, `in_order: true` (when each task starts after the one before it), `private`, and `tasks`.
- Inside each task's `notes`, write steps as `- [ ]` checklist lines. Each task can also include `dueDate` and `needsAbout`.
- Planmere generates all IDs for you. If a network or server error leaves the result unclear, retrying the same call within 10 minutes reuses those IDs so nothing is created twice.
- Work through the guide with `what_is_next` (shows the next open task in order), `tick_step` (ticks checklist steps by number or text), and `finish` (completes a task, or a whole group with `group: true`).

## Settings

The Claude Desktop extension asks only for the key; these settings are for npx.

| Environment variable | Required | Default | Description |
|---|---|---|---|
| `PLANMERE_MCP_KEY` | Yes | - | Your Planmere MCP key (`pmk_...`) from Settings > MCP. Never share your key. |
| `PLANMERE_MCP_HOST` | No | `https://app.planmere.com` | Planmere HTTPS host URL. |
| `PLANMERE_CF_ACCESS_CLIENT_ID` | No | - | Cloudflare Access service token client ID (dev environments only). |
| `PLANMERE_CF_ACCESS_CLIENT_SECRET` | No | - | Cloudflare Access service token client secret (dev environments only). |

## Developer notes

### Short-form table (pattern for the hosted MCP)

Source of truth: `src/format/short-table.ts` (`SHORT_FORM_TABLE`). Each list row joins non-empty columns with ` | `, drops trailing empty fields, and shows middle empty fields as `-`.

| Kind | Fields (in order) |
|---|---|
| `feature` | `code`, `status`, `name`, `expectedFinish`, `effectiveRelease.release.name`, `health.colour` |
| `task` | `code`, `status`, `name`, `dueDate`, `assignee.name`, `linkedItem.code`, `private` |
| `release` | `code`, `status`, `name`, `expectedDate`, `targetDate` |
| `milestone` | `code`, `status`, `name`, `expectedDate`, `targetDate` |
| `project` | `code`, `status`, `name`, `expectedFinish`, `targetEnd` |
| `workspace` | `name`, `id` |
| `group` | `code`, `name`, `expectedFinish`, `finish` |
| `dependency` | `code`, `status`, `name`, `dueDate`, `linkedItem.code` |
| `module` | `name`, `doneCount`, `featureCount` |
| `person` | `status`, `name`, `jobRole.name`, `openTrackCount`, `openTaskCount` |
| `activity` | `occurredAt`, `actor.displayName`, `via.keyName`, `item.code`, `entryKind`, `changes` |

Conventions for both local and hosted MCP:

- Return a single text content block with no `structuredContent`.
- Print `late` on feature rows when `health.colour` is `amber` or `red`, and `private` on task rows when `private === true`.
- Keep `detail: "full"` as compact JSON, keep warnings and errors in full, never summarise text, and run secret redaction over every answer (short and full).
- Keep full contract descriptions and validation rules in `describe_operation` and validate every resolved request against the original operation schema.

## License

MIT
