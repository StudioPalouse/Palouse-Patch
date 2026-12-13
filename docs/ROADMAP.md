# Patch roadmap

Where Patch is going and what's waiting. Add new ideas under **Investigate** with the question to answer. Move an item to **Shipped** (with the date) once it's merged to main.

## Shipped

| Date | What |
|---|---|
| 2026-11 | MVP catalog: systems, owners, use cases, artifacts, teams, search, activity log, REST API and tokens, Docker and Fly deploy |
| 2026-11 | Email through Resend: invitations, password reset (self-service and admin-triggered) |
| 2026-11 | Work-email-only sign-up (`PATCH_REQUIRE_WORK_EMAIL`) |
| 2026-11 | Dark mode (system, light or dark; saved per browser) |
| 2026-11 | People who haven't joined Patch: name owners before they join, Patch access status, invite from a person, automatic linking on join |
| 2026-11 | AI governance: AI council review stages with risk tiers, AI tool requests, AI inventory (AI profiles on systems), capability rulings, usage snapshots and team rollout |
| 2026-11 | MCP server at `/mcp` with read tools (`search`, `list_systems`, `get_system`, `find_owner`, `list_use_cases`, `find_artifacts`, `list_ai_tools`), and API tokens scoped read-only or read and write |
| 2026-11 | OAuth 2.1 sign-in for MCP clients: discovery, client ID metadata documents and dynamic registration, PKCE, choose an org at sign-in, consent with opt-in write access; tokens bound to one org |
| 2026-11 | Nightly database backups: `pg_dump` to Tigris from a scheduled Fly machine, a test restore of every dump, 30-day and monthly retention, failure alerts by email |
| 2026-12 | Connected apps in Settings: see and disconnect MCP clients; disconnecting cuts a client off at once |
| 2026-12 | Support routes on systems: a help address or an external request form, and a "Get help" button |
| 2026-12 | Roles: admins, system owners and users; use cases and artifacts from users go to the system's owners for review |
| 2026-12 | Admin center for master admins: every organization, suspend, rename, delete, members, read-only catalog, activity log |
| 2026-12 | Services (outside providers like Principal or Carta) alongside systems; vendors with an external contact and many systems each; status page links; status updates posted by owners during outages; security incidents with per-system impact and the vendor's response |
| 2026-12 | Organization addresses (`/{slug}/`), an org switcher, and old links redirected into your current org |
| 2026-12 | Settings in sections, with Import and export moved there; admins can turn parts of Patch off per organization |
| 2026-12 | Onboarding: first-run setup, a catalog of popular systems and vendors to pick from, adding many systems at once, a getting-started checklist, and a vendor picker that catches typos |
| 2026-12 | Import from Microsoft Entra ID: connect by admin consent, check for enterprise apps, add them as systems matched to the catalog |
| 2026-12 | Logos for systems and services: site icons fetched safely by the server and cached, or uploaded by admins and owners |
| 2026-12 | CSV import and export for systems and services, people, vendors and the AI inventory: preview each row before importing, all-or-nothing imports, blank cells never erase, owners and vendors added by name |

## Next

1. **SSO**: OIDC and SAML.
2. **MCP write tools** as needs come up. `request_ai_tool` is done.

## Later

- **Identity provider import, next steps:** Okta and Google Workspace on the same design; a nightly check that lists new apps for an admin (with the job queue planned for Licenses); sign-in counts per app (needs `AuditLog.Read.All`).

- **Security incident feeds:** suggest incidents from public sources (CISA Known Exploited Vulnerabilities, vendor status and advisory RSS) matched to the org's vendors, for an admin to accept.
- **Status update notifications:** let people follow a system or service and get an email when its owners post an update.

- **Licenses and usage:** contracts, seats, cost, renewal reminders through a Postgres-backed job queue (pg-boss), usage snapshots for all systems, not just AI tools.
- **Rollouts and adoption:** initiatives to roll a system out to teams, stages, champions, training resources and feedback. Builds on the AI team-rollout data.
- **AI governance follow-ups:**
  - Let reviewers override a request's computed risk tier, with a reason, and re-plan its remaining stages.
  - Reminder emails for re-reviews coming due and for requests waiting too long at one stage.
  - Usage integrations (Microsoft 365 Copilot, ChatGPT Enterprise and Claude admin APIs) that post usage snapshots automatically.
  - Customisable intake questions per org.
- Postgres row-level security as defence in depth for multi-tenancy.

## Investigate

### MCP gateway for AI agents

**Question:** should Patch act as an MCP gateway: a single, governed MCP endpoint through which AI agents reach the tools catalogued in Patch? This is separate from the MCP server above, which only exposes Patch's own data.

Why it might fit: Patch already knows which systems exist, who owns them, which AI capabilities the council approved, and under what conditions. A gateway could enforce that, so an agent only reaches tools and capabilities that are approved, and every call is logged against the system and the agent.

To find out:
- Demand: do target customers want the gateway inside their catalog, or would they rather use their identity provider, API gateway or an existing MCP gateway product, with Patch supplying the policy?
- Policy model: how approved capabilities, conditions and risk tiers map to allow and deny rules per agent, user and tool, and whether agents should be registered as artifacts.
- Authentication: OAuth 2.1 for agents, per-user delegation versus service identities, and storing downstream credentials (a secrets vault would be a new dependency).
- Architecture: proxying third-party MCP servers versus hosting connectors, latency, and whether the gateway fits the "one container, cheap to run" goal or needs to be a separate service.
- Audit and adoption: whether gateway traffic can replace hand-entered usage snapshots as the adoption source.
- Security: prompt-injection and tool-poisoning risks of proxying third-party servers, and tenant isolation for hosted customers.
- Build versus integrate: survey existing open source MCP gateways and the current state of the MCP specification before committing.

Outcome wanted: a short recommendation (build, integrate or skip) with a rough scope. Logged 2026-11-22, to pick up after the AI governance features settle.

## Operations housekeeping

- Disconnect the repository from Fly's GitHub integration so it stops opening launch PRs.
- Set `PATCH_ALLOW_SIGNUP=false` on the hosted app once the first teams have signed up.
