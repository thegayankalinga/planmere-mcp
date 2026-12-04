# @planmere/mcp

Local MCP server (`planmere-mcp`) for Planmere. It connects your AI app to Planmere over stdio using MCP and calls `/mcp/v1/*` over HTTPS with your personal MCP key.

Requires Node.js 24 or newer when run with `npx`.

## Setup

Create an MCP key in Planmere under **Settings > MCP**.

Never share your key. Treat it like a password, do not commit it to version control, and revoke it in **Settings > MCP** if it is ever exposed.

### 1. Claude Desktop

Download `planmere.mcpb` from the latest GitHub Release on `thegayankalinga/planmere-mcp`, open it with Claude Desktop, and enter your `PLANMERE_MCP_KEY` when prompted.

### 2. Claude Code

```bash
claude mcp add planmere --env PLANMERE_MCP_KEY=<your-key> -- npx -y @planmere/mcp
```

### 3. Other MCP apps (JSON)

Add this entry to your app's MCP configuration file:

```json
{
  "mcpServers": {
    "planmere": {
      "command": "npx",
      "args": ["-y", "@planmere/mcp"],
      "env": {
        "PLANMERE_MCP_KEY": "<your-key>"
      }
    }
  }
}
```

## Settings

| Environment variable | Required | Default | Description |
|---|---|---|---|
| `PLANMERE_MCP_KEY` | Yes | - | Your Planmere MCP key (`pmk_...`) from Settings > MCP. Never share your key. |
| `PLANMERE_MCP_HOST` | No | `https://app.planmere.com` | Planmere HTTPS host URL. |
| `PLANMERE_CF_ACCESS_CLIENT_ID` | No | - | Cloudflare Access service token client ID (dev environments only). |
| `PLANMERE_CF_ACCESS_CLIENT_SECRET` | No | - | Cloudflare Access service token client secret (dev environments only). |

## License

MIT
