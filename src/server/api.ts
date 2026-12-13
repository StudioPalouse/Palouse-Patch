import { Hono, type Context } from "hono";
import * as aiCouncil from "../core/ai-council.ts";
import * as aiInventory from "../core/ai-inventory.ts";
import * as aiRequests from "../core/ai-requests.ts";
import * as artifacts from "../core/artifacts.ts";
import * as connectedApps from "../core/connected-apps.ts";
import * as csv from "../core/csv-transfer.ts";
import { listAudit } from "../core/audit.ts";
import * as members from "../core/members.ts";
import * as people from "../core/people.ts";
import { search } from "../core/search.ts";
import { isAdmin, ownedSystemIds, requireAdmin } from "../core/authz.ts";
import { listAwaitingReview } from "../core/review.ts";
import { orgSummary } from "../core/org-slugs.ts";
import { getCatalog } from "../core/catalog.ts";
import * as identity from "../core/identity.ts";
import * as icons from "../core/site-icons.ts";
import { entraConsent } from "./integrations.ts";
import { dismissGettingStarted, gettingStarted } from "../core/getting-started.ts";
import { getFeatures, requireFeature, setFeatures } from "../core/features.ts";
import type { Feature } from "../shared/features.ts";
import * as incidents from "../core/incidents.ts";
import * as status from "../core/status.ts";
import * as systems from "../core/systems.ts";
import * as vendors from "../core/vendors.ts";
import * as teams from "../core/teams.ts";
import * as tokens from "../core/tokens.ts";
import * as useCases from "../core/use-cases.ts";
import { AppError } from "../core/errors.ts";
import { auth } from "./auth.ts";
import { ctxOf, requireOrg, type Env } from "./context.ts";

const str = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
const bool = (v: string | undefined) => (v === undefined ? undefined : v === "true");

async function body(c: { req: { json: () => Promise<unknown> } }) {
  try {
    return (await c.req.json()) as any;
  } catch {
    throw new AppError(400, "bad_request", "Request body must be JSON");
  }
}

/**
 * Logos are user-influenced bytes served from Patch's own origin: the real type
 * was sniffed when stored, and the CSP keeps an SVG opened directly from
 * running anything.
 */
function image(c: Context<Env>, img: icons.Image | null) {
  if (!img) return c.body(null, 404, { "cache-control": "private, max-age=3600" });
  return c.body(new Uint8Array(img.data), 200, {
    "content-type": img.contentType,
    "cache-control": "private, max-age=86400",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
}

/** Which part of Patch a path belongs to, for parts an org can switch off. */
const FEATURE_ROUTES: [RegExp, Feature][] = [
  [/^\/vendors(\/|$)/, "vendors"],
  [/^\/use-cases(\/|$)/, "use_cases"],
  [/^\/artifacts(\/|$)/, "artifacts"],
  [/^\/incidents(\/|$)/, "incidents"],
  [/^\/ai(\/|$)/, "ai"],
  [/^\/systems\/[^/]+\/ai(\/|$)/, "ai"],
  [/^\/(import|export)\/vendors/, "vendors"],
  [/^\/(import|export)\/ai-inventory/, "ai"],
];

/** REST API v1. Thin: parse the request, call core, return JSON. */
export const api = new Hono<Env>()
  .use("*", requireOrg)
  .use("*", async (c, next) => {
    const path = c.req.path.replace(/^\/api\/v1/, "");
    for (const [pattern, feature] of FEATURE_ROUTES) if (pattern.test(path)) await requireFeature(ctxOf(c), feature);
    await next();
  })

  .get("/me", async (c) => {
    const ctx = ctxOf(c);
    const isCouncil = await aiCouncil.isCouncilMember(ctx.db, ctx.orgId, ctx.actor.userId);
    return c.json({
      data: {
        orgId: ctx.orgId,
        org: await orgSummary(ctx),
        features: await getFeatures(ctx),
        role: ctx.role,
        actor: ctx.actor,
        readOnly: !!ctx.readOnly,
        isCouncil,
        isAdmin: isAdmin(ctx),
        ownedSystemIds: [...(await ownedSystemIds(ctx))],
      },
    });
  })
  .get("/catalog", async (c) => c.json({ data: await getCatalog(ctxOf(c)) }))
  .get("/integrations", async (c) => c.json({ data: await identity.listConnections(ctxOf(c)) }))
  .post("/integrations/entra/connect", async (c) => {
    const ctx = ctxOf(c);
    requireAdmin(ctx, "Only admins can connect an identity provider");
    return c.json({ data: { url: entraConsent(ctx.orgId, ctx.actor.userId) } });
  })
  .get("/integrations/:provider/apps", async (c) => {
    const provider = c.req.param("provider");
    if (!identity.isProvider(provider)) throw new AppError(404, "not_found", "Not found");
    return c.json({ data: await identity.discoverApps(ctxOf(c), provider) });
  })
  .delete("/integrations/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!identity.isProvider(provider)) throw new AppError(404, "not_found", "Not found");
    await identity.disconnect(ctxOf(c), provider);
    return c.body(null, 204);
  })
  .get("/getting-started", async (c) => c.json({ data: await gettingStarted(ctxOf(c)) }))
  .post("/getting-started/dismiss", async (c) => {
    await dismissGettingStarted(ctxOf(c));
    return c.body(null, 204);
  })
  .get("/settings/features", async (c) => c.json({ data: await getFeatures(ctxOf(c)) }))
  .put("/settings/features", async (c) => c.json({ data: await setFeatures(ctxOf(c), await body(c)) }))
  .get("/review", async (c) => c.json({ data: await listAwaitingReview(ctxOf(c)) }))
  .get("/search", async (c) => c.json({ data: await search(ctxOf(c), c.req.query("q") ?? "") }))
  .get("/activity", async (c) => {
    const before = str(c.req.query("before"));
    return c.json({
      data: await listAudit(ctxOf(c), {
        entityType: str(c.req.query("entityType")),
        entityId: str(c.req.query("entityId")),
        before: before ? new Date(before) : undefined,
        limit: Number(c.req.query("limit") ?? 50),
      }),
    });
  })

  // CSV export (anyone in the org) and import (admins). Import previews unless `apply` is true.
  .get("/export/:file", async (c) => {
    const m = /^(.+?)(-template)?\.csv$/.exec(c.req.param("file"));
    const dataset = m?.[1] ?? "";
    if (!csv.isDataset(dataset)) throw new AppError(404, "not_found", "Not found");
    const text = m![2] ? csv.templateCsv(dataset) : await csv.exportCsv(ctxOf(c), dataset);
    const day = new Date().toISOString().slice(0, 10);
    // The byte order mark tells Excel the file is UTF-8.
    return c.body(`\uFEFF${text}`, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="patch-${dataset}${m![2] ? "-template" : `-${day}`}.csv"`,
      "cache-control": "no-store",
    });
  })
  .post("/import/:dataset", async (c) => {
    const dataset = c.req.param("dataset");
    if (!csv.isDataset(dataset)) throw new AppError(404, "not_found", "Not found");
    const b = await body(c);
    if (typeof b?.csv !== "string") throw new AppError(400, "bad_request", "Send the file's text as `csv`");
    return c.json({ data: await csv.importCsv(ctxOf(c), dataset, b.csv, { dryRun: b.apply !== true }) });
  })

  // Systems
  .get("/systems", async (c) =>
    c.json({
      data: await systems.listSystems(ctxOf(c), {
        q: str(c.req.query("q")),
        lifecycle: str(c.req.query("lifecycle")),
        isPlatform: bool(c.req.query("isPlatform")),
        kind: str(c.req.query("kind")),
        vendorId: str(c.req.query("vendorId")),
      }),
    }),
  )
  .post("/systems", async (c) => c.json({ data: await systems.createSystem(ctxOf(c), await body(c)) }, 201))
  .get("/systems/:id/logo", async (c) => image(c, await icons.systemLogo(ctxOf(c), c.req.param("id"))))
  .put("/systems/:id/logo", async (c) => {
    await icons.setSystemLogo(ctxOf(c), c.req.param("id"), await body(c));
    return c.body(null, 204);
  })
  .delete("/systems/:id/logo", async (c) => {
    await icons.removeSystemLogo(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/icons", async (c) => image(c, await icons.iconForUrl(ctxOf(c), c.req.query("url") ?? "")))
  .post("/systems/bulk", async (c) => {
    const b = await body(c);
    if (!Array.isArray(b?.systems)) throw new AppError(400, "bad_request", "Send the systems to add as `systems`");
    return c.json({ data: await systems.createSystems(ctxOf(c), b.systems) }, 201);
  })
  .get("/systems/:id", async (c) => c.json({ data: await systems.getSystem(ctxOf(c), c.req.param("id")) }))
  .put("/systems/:id", async (c) =>
    c.json({ data: await systems.updateSystem(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/systems/:id", async (c) => {
    await systems.deleteSystem(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })
  .put("/systems/:id/support", async (c) =>
    c.json({ data: await systems.setSystemSupport(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .post("/systems/:id/owners", async (c) =>
    c.json({ data: await systems.addSystemOwner(ctxOf(c), c.req.param("id"), await body(c)) }, 201),
  )
  .delete("/systems/:id/owners/:ownershipId", async (c) => {
    await systems.removeSystemOwner(ctxOf(c), c.req.param("id"), c.req.param("ownershipId"));
    return c.body(null, 204);
  })
  .get("/systems/:id/updates", async (c) =>
    c.json({ data: await status.listSystemUpdates(ctxOf(c), c.req.param("id"), Number(c.req.query("limit") ?? 20)) }),
  )
  .post("/systems/:id/updates", async (c) =>
    c.json({ data: await status.postSystemUpdate(ctxOf(c), c.req.param("id"), await body(c)) }, 201),
  )
  .delete("/systems/:id/updates/:updateId", async (c) => {
    await status.deleteSystemUpdate(ctxOf(c), c.req.param("id"), c.req.param("updateId"));
    return c.body(null, 204);
  })

  // Vendors
  .get("/vendors", async (c) => c.json({ data: await vendors.listVendors(ctxOf(c), { q: str(c.req.query("q")) }) }))
  .post("/vendors", async (c) => c.json({ data: await vendors.createVendor(ctxOf(c), await body(c)) }, 201))
  .get("/vendors/:id", async (c) => c.json({ data: await vendors.getVendor(ctxOf(c), c.req.param("id")) }))
  .put("/vendors/:id", async (c) => c.json({ data: await vendors.updateVendor(ctxOf(c), c.req.param("id"), await body(c)) }))
  .delete("/vendors/:id", async (c) => {
    await vendors.deleteVendor(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // Security incidents
  .get("/incidents", async (c) =>
    c.json({
      data: await incidents.listIncidents(ctxOf(c), {
        q: str(c.req.query("q")),
        status: str(c.req.query("status")),
        open: bool(c.req.query("open")),
        vendorId: str(c.req.query("vendorId")),
      }),
    }),
  )
  .post("/incidents", async (c) => c.json({ data: await incidents.createIncident(ctxOf(c), await body(c)) }, 201))
  .get("/incidents/:id", async (c) => c.json({ data: await incidents.getIncident(ctxOf(c), c.req.param("id")) }))
  .put("/incidents/:id", async (c) => c.json({ data: await incidents.updateIncident(ctxOf(c), c.req.param("id"), await body(c)) }))
  .delete("/incidents/:id", async (c) => {
    await incidents.deleteIncident(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })
  .put("/incidents/:id/impacts/:systemId", async (c) =>
    c.json({ data: await incidents.setIncidentImpact(ctxOf(c), c.req.param("id"), c.req.param("systemId"), await body(c)) }),
  )
  .delete("/incidents/:id/impacts/:systemId", async (c) => {
    await incidents.removeIncidentImpact(ctxOf(c), c.req.param("id"), c.req.param("systemId"));
    return c.body(null, 204);
  })

  // Use cases
  .get("/use-cases", async (c) =>
    c.json({
      data: await useCases.listUseCases(ctxOf(c), {
        q: str(c.req.query("q")),
        status: str(c.req.query("status")),
        teamId: str(c.req.query("teamId")),
        systemId: str(c.req.query("systemId")),
      }),
    }),
  )
  .post("/use-cases", async (c) => c.json({ data: await useCases.createUseCase(ctxOf(c), await body(c)) }, 201))
  .get("/use-cases/:id", async (c) => c.json({ data: await useCases.getUseCase(ctxOf(c), c.req.param("id")) }))
  .put("/use-cases/:id", async (c) =>
    c.json({ data: await useCases.updateUseCase(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .post("/use-cases/:id/review", async (c) =>
    c.json({ data: await useCases.reviewUseCase(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/use-cases/:id", async (c) => {
    await useCases.deleteUseCase(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // Artifacts
  .get("/artifacts", async (c) =>
    c.json({
      data: await artifacts.listArtifacts(ctxOf(c), {
        q: str(c.req.query("q")),
        systemId: str(c.req.query("systemId")),
        ownerId: str(c.req.query("ownerId")),
        type: str(c.req.query("type")),
        status: str(c.req.query("status")),
      }),
    }),
  )
  .post("/artifacts", async (c) => c.json({ data: await artifacts.createArtifact(ctxOf(c), await body(c)) }, 201))
  .get("/artifacts/:id", async (c) => c.json({ data: await artifacts.getArtifact(ctxOf(c), c.req.param("id")) }))
  .put("/artifacts/:id", async (c) =>
    c.json({ data: await artifacts.updateArtifact(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .post("/artifacts/:id/review", async (c) =>
    c.json({ data: await artifacts.reviewArtifact(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/artifacts/:id", async (c) => {
    await artifacts.deleteArtifact(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // People
  .get("/people", async (c) =>
    c.json({
      data: await people.listPeople(ctxOf(c), { q: str(c.req.query("q")), teamId: str(c.req.query("teamId")) }),
    }),
  )
  .post("/people", async (c) => c.json({ data: await people.createPerson(ctxOf(c), await body(c)) }, 201))
  .get("/people/:id", async (c) => c.json({ data: await people.getPerson(ctxOf(c), c.req.param("id")) }))
  .put("/people/:id", async (c) =>
    c.json({ data: await people.updatePerson(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/people/:id", async (c) => {
    await people.deletePerson(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // Teams
  .get("/teams", async (c) => c.json({ data: await teams.listTeams(ctxOf(c), { q: str(c.req.query("q")) }) }))
  .post("/teams", async (c) => c.json({ data: await teams.createTeam(ctxOf(c), await body(c)) }, 201))
  .get("/teams/:id", async (c) => c.json({ data: await teams.getTeam(ctxOf(c), c.req.param("id")) }))
  .put("/teams/:id", async (c) => c.json({ data: await teams.updateTeam(ctxOf(c), c.req.param("id"), await body(c)) }))
  .delete("/teams/:id", async (c) => {
    await teams.deleteTeam(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // AI council (review stages)
  .get("/ai/council", async (c) => c.json({ data: await aiCouncil.listStages(ctxOf(c)) }))
  .post("/ai/council/stages", async (c) => c.json({ data: await aiCouncil.createStage(ctxOf(c), await body(c)) }, 201))
  .put("/ai/council/order", async (c) => {
    await aiCouncil.reorderStages(ctxOf(c), (await body(c))?.ids);
    return c.body(null, 204);
  })
  .put("/ai/council/stages/:id", async (c) =>
    c.json({ data: await aiCouncil.updateStage(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/ai/council/stages/:id", async (c) => {
    await aiCouncil.deleteStage(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // AI tool requests
  .get("/ai/requests", async (c) => {
    const status = str(c.req.query("status"));
    aiRequests.assertKnownStatus(status);
    return c.json({
      data: await aiRequests.listRequests(ctxOf(c), {
        q: str(c.req.query("q")),
        status,
        mine: c.req.query("mine") === "true",
        awaiting: c.req.query("awaiting") === "me",
      }),
    });
  })
  .post("/ai/requests", async (c) => c.json({ data: await aiRequests.createRequest(ctxOf(c), await body(c)) }, 201))
  .get("/ai/requests/:id", async (c) => c.json({ data: await aiRequests.getRequest(ctxOf(c), c.req.param("id")) }))
  .put("/ai/requests/:id", async (c) =>
    c.json({ data: await aiRequests.resubmitRequest(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .post("/ai/requests/:id/decision", async (c) =>
    c.json({ data: await aiRequests.decideRequest(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .post("/ai/requests/:id/comments", async (c) => {
    await aiRequests.commentOnRequest(ctxOf(c), c.req.param("id"), await body(c));
    return c.body(null, 204);
  })
  .post("/ai/requests/:id/withdraw", async (c) =>
    c.json({ data: await aiRequests.withdrawRequest(ctxOf(c), c.req.param("id")) }),
  )

  // AI inventory and adoption
  .get("/ai/inventory", async (c) => c.json({ data: await aiInventory.listInventory(ctxOf(c)) }))
  .get("/systems/:id/ai", async (c) => c.json({ data: await aiInventory.getAiDetails(ctxOf(c), c.req.param("id")) }))
  .put("/systems/:id/ai", async (c) =>
    c.json({ data: await aiInventory.saveAiProfile(ctxOf(c), c.req.param("id"), await body(c)) }),
  )
  .delete("/systems/:id/ai", async (c) => {
    await aiInventory.removeAiProfile(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })
  .post("/systems/:id/ai/capabilities", async (c) =>
    c.json({ data: await aiInventory.addCapability(ctxOf(c), c.req.param("id"), await body(c)) }, 201),
  )
  .put("/systems/:id/ai/capabilities/:capabilityId", async (c) =>
    c.json({
      data: await aiInventory.updateCapability(ctxOf(c), c.req.param("id"), c.req.param("capabilityId"), await body(c)),
    }),
  )
  .delete("/systems/:id/ai/capabilities/:capabilityId", async (c) => {
    await aiInventory.deleteCapability(ctxOf(c), c.req.param("id"), c.req.param("capabilityId"));
    return c.body(null, 204);
  })
  .post("/systems/:id/ai/usage", async (c) =>
    c.json({ data: await aiInventory.recordUsage(ctxOf(c), c.req.param("id"), await body(c)) }, 201),
  )
  .delete("/systems/:id/ai/usage/:snapshotId", async (c) => {
    await aiInventory.deleteUsage(ctxOf(c), c.req.param("id"), c.req.param("snapshotId"));
    return c.body(null, 204);
  })
  .put("/systems/:id/ai/rollouts/:teamId", async (c) =>
    c.json({ data: await aiInventory.setRollout(ctxOf(c), c.req.param("id"), c.req.param("teamId"), await body(c)) }),
  )

  // Members (admin actions)
  .post("/members/:userId/password-reset", async (c) =>
    c.json({
      data: await members.sendMemberPasswordReset(ctxOf(c), c.req.param("userId"), async (email) => {
        await auth.api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" } });
      }),
    }),
  )

  // Connected apps (MCP clients the calling user signed in to)
  .get("/connected-apps", async (c) => c.json({ data: await connectedApps.listConnectedApps(ctxOf(c)) }))
  .delete("/connected-apps/:id", async (c) => {
    await connectedApps.disconnectApp(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  })

  // API tokens (for the calling user)
  .get("/tokens", async (c) => c.json({ data: await tokens.listApiTokens(ctxOf(c)) }))
  .post("/tokens", async (c) => {
    const ctx = ctxOf(c);
    if (ctx.actor.type === "token") throw new AppError(403, "forbidden", "Tokens cannot create tokens");
    return c.json({ data: await tokens.createApiToken(ctx, await body(c)) }, 201);
  })
  .delete("/tokens/:id", async (c) => {
    await tokens.revokeApiToken(ctxOf(c), c.req.param("id"));
    return c.body(null, 204);
  });
