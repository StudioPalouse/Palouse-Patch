# Patch

Patch is an open source, lightweight catalog of the systems your business runs on. Like a garden patch, it is where your organization's tools, owners and use cases live and grow.

- **Systems**: every tool and application, with lifecycle, criticality and vendor
- **Quick start**: a new organization is set up in three steps (choose what to use, pick systems from a catalog of about 270 popular ones, invite the team), and admins can add many systems at once from the same catalog later. Vendor names are suggested as you type and likely typos ("Microsft") are caught before they become a new vendor
- **Import from Microsoft Entra ID**: an admin connects the tenant once (read-only, by admin consent), checks for the enterprise apps people sign in to, and adds the ones they want as systems, matched to the catalog for vendor and category
- **Logos**: every system and service shows its logo, taken from its link's site (or its vendor's) by Patch's server and cached, so browsers never load it from the vendor or a third party. Admins and owners can upload their own. Systems without one show their initial
- **Getting help**: each system can say where to go when something breaks, either an email to the supporting team's help address or an external request form (Zendesk, ServiceNow, Jira Service Management...), behind a "Get help" button. Admins and the system's owners set it up
- **Owners**: business owners, technical owners, admins and champions. Anyone can be named before they join Patch; each person shows whether they're in Patch, invited, or not yet, and is linked automatically when they join with the same email
- **Use cases**: what the business actually uses each system for
- **Artifacts**: flows, apps, forms and agents built on platforms like Power Automate, Appian and Nintex, with direct links back to them
- **AI governance**: team members request AI tools, features and agents; your AI council reviews them through ordered stages chosen by risk tier; approved tools land in an AI inventory with capability rulings, usage and team adoption
- **Roles**: admins can change anything; a system's owners can change that system; everyone else can see everything, request AI tools, and submit use cases and artifacts for an owner to approve (see [Roles](#roles))
- **Activity log**: every change, who made it, and when
- **Admin center** for whoever runs the install: every organization that has signed up, with suspend, rename, delete, member management and a read-only, logged view of each catalog (`PATCH_PLATFORM_ADMINS`, `PATCH_ADMIN_HOST`)
- **Organization addresses**: every organization has its own address (`patch.palouse.ai/acme/`), and people who belong to several switch between them from the menu under the logo. Old links without an organization open in the one you used last
- **Turn parts off**: admins can switch off Services, Vendors, Use cases, Artifacts, Security incidents or AI governance under Settings, Features. A part that is off disappears from the menu, search, the Overview and MCP, and its API answers 404; its data is kept for when it is switched back on
- **Dark mode**: follows the system setting, or pick light or dark from the header
- **REST API and MCP server**, so scripts and AI assistants like Claude and Microsoft Copilot can use Patch. Assistants connect by signing in (OAuth), or with a personal API token (read-only or read and write)

It is meant as a simple alternative to heavyweight enterprise architecture tools, easy enough for IT and business teams to keep up to date.

Coming next: write tools for MCP, SSO, and license tracking. See [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Roles

| | Admin | Owner of a system | User |
| --- | --- | --- | --- |
| See everything | Yes | Yes | Yes |
| Request AI tools | Yes | Yes | Yes |
| Submit use cases and artifacts | Added straight away | Added straight away for systems they own | Sent for review |
| Change a system's details, support route, owners and AI governance data | Any system | Systems they own | No |
| Approve or decline submitted use cases and artifacts | Any | For systems they own | No |
| Add or delete systems; manage People, Teams, members and the AI council | Yes | No | No |

Admin and User are organization roles, set under Settings, Members (the organization's creator is always an admin). Owner isn't a role you assign: anyone named in a system's Owners card who has joined Patch is an owner of that system. A submission for a system nobody owns in Patch goes to the admins. API tokens and MCP connections act with the permissions of the person who made them.

## Self-hosting

You need Docker.

```bash
export BETTER_AUTH_SECRET=$(openssl rand -base64 32)
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
docker compose up -d
```

Open http://localhost:3000, create an account and name your organization. To stop strangers from registering after your team has signed up, set `PATCH_ALLOW_SIGNUP=false` and restart.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | | Postgres connection string |
| `BETTER_AUTH_SECRET` | | Session signing secret, at least 32 characters |
| `PATCH_BASE_URL` | `http://localhost:3000` | Public URL of the app. Must be `https` (or localhost) for MCP clients to connect by signing in |
| `PATCH_ALLOW_SIGNUP` | `true` | Allow new accounts |
| `PATCH_AUTO_MIGRATE` | `true` | Apply database migrations on startup |
| `PATCH_ENTRA_CLIENT_ID`, `PATCH_ENTRA_CLIENT_SECRET` | | Your Microsoft app, so admins can find the apps their people sign in to with Entra ID (see [Entra ID import](docs/operations.md#entra-id-import)). Unset: hidden |
| `PATCH_CLIENT_IP_HEADER` | | Header your proxy puts the visitor's IP in (e.g. `x-real-ip`), so sign-in rate limits count per visitor. Only set one the proxy always overwrites. Unset: `x-forwarded-for`, if it holds a single address |
| `PATCH_SITE_ICONS` | `true` | Fetch site icons for logos. Set `false` on installs without internet access (initials are shown instead) |
| `PORT` | `3000` (`8080` in the image) | HTTP port |

## Development

Requires Node 22.18+ (the server runs TypeScript directly, no build step), pnpm and Postgres 16.

```bash
pnpm install
cp .env.example .env   # point DATABASE_URL at your local Postgres
pnpm dev               # API on :3000 (applies migrations)
pnpm dev:web           # UI with hot reload on :5173
```

| Command | What it does |
|---|---|
| `pnpm test` | Integration tests against a real Postgres (`TEST_DATABASE_URL`, default `patch_test`) |
| `pnpm typecheck` | TypeScript checks |
| `pnpm db:generate` | Create a migration after editing `src/db/schema.ts` |
| `pnpm build` | Build the web UI into `dist/web` |

## API

All endpoints live under `/api/v1` and accept either a browser session or `Authorization: Bearer <token>`. A token always acts in its own organization; a browser session can name one with the `x-patch-org: <slug>` header (the web app sends the slug from its address), otherwise it uses the organization last opened. Create tokens under Settings, API tokens. Tokens are read-only unless you choose **Read and write**; a read-only token gets `403` on any change.

```bash
curl -H "Authorization: Bearer $PATCH_TOKEN" https://your-patch/api/v1/systems
```

Resources: `systems` (plus `systems/:id/owners`, `systems/:id/support` and `systems/:id/updates`), `vendors`, `incidents`, `use-cases`, `artifacts`, `people`, `teams`, `search?q=`, `activity`, `tokens`, `connected-apps`.

CSV: `GET export/<dataset>.csv` downloads a dataset and `GET export/<dataset>-template.csv` the import headers, where `<dataset>` is `systems`, `people`, `vendors` or `ai-inventory`. Admins import with `POST import/<dataset>` and `{"csv": "<file text>"}`, which previews what each row would do; add `"apply": true` to import. An import with any problem row changes nothing.

```bash
curl -H "Authorization: Bearer $PATCH_TOKEN" -o systems.csv https://your-patch/api/v1/export/systems.csv
```

## MCP server

Patch serves the [Model Context Protocol](https://modelcontextprotocol.io) at `/mcp` (Streamable HTTP), so AI assistants can look things up in your catalog.

Tools: `search`, `list_systems`, `get_system`, `find_owner`, `list_use_cases`, `find_artifacts` and `list_ai_tools`. They accept a record's id or name, and every result links back to its page in Patch. `get_system` and `find_owner` include the system's support route, so an assistant can tell people where to ask for help.

Connections that may make changes also get `request_ai_tool`, which submits an AI tool request to the AI council exactly as the form in Patch does. The assistant has to answer each risk question, Patch computes the risk tier, the reviewers are notified, and the request is logged against you in the activity log. Read-only connections don't see this tool.

**Sign in (OAuth 2.1).** Add `https://your-patch/mcp` as a remote MCP server in Claude, VS Code or any client that supports MCP authorization. The client opens Patch in your browser: you sign in, choose an organization if you belong to several, and approve the connection. It's read-only unless you tick "Also allow changes". A connection can only see the organization it was approved for, and stops working as soon as you leave that organization or disconnect it under Settings, Connected apps. Clients register through a client ID metadata document or dynamic client registration.

```bash
claude mcp add --transport http patch https://your-patch/mcp
```

**API token.** For clients without OAuth support, create a token in Settings (a **read-only** token is the right choice for assistants unless you want them to submit AI tool requests) and send it as a header:

```bash
claude mcp add --transport http patch https://your-patch/mcp --header "Authorization: Bearer $PATCH_TOKEN"
```

OAuth needs `PATCH_BASE_URL` to be `https` (or localhost for development); on plain HTTP installs it's switched off and only API tokens work.

## License

[AGPL-3.0](LICENSE). Contributions require agreeing to the CLA described in [CONTRIBUTING.md](CONTRIBUTING.md).
