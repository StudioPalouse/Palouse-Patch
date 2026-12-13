import { currentOrgSlug } from "./org.ts";
import type { Features } from "../../shared/features.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** Headers for /api/v1: the org in the URL, so each tab works on its own org. */
export function apiHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  const slug = currentOrgSlug();
  if (slug) headers["x-patch-org"] = slug;
  if (json) headers["content-type"] = "application/json";
  return headers;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: "include",
    headers: apiHeaders(body !== undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? res.statusText, e.fields);
  }
  return json.data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body: unknown) => request<T>("POST", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: (path: string) => request<void>("DELETE", path),
};

/** A plain link into the API (a download), with the org it's for. */
export const apiHref = (path: string) => {
  const slug = currentOrgSlug();
  return `/api/v1${path}${slug ? `${path.includes("?") ? "&" : "?"}org=${encodeURIComponent(slug)}` : ""}`;
};

export const qs = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `?${s}` : "";
};

// Response shapes (kept loose on purpose; the API is the source of truth).
export type Owner = { access?: PatchAccess; id: string; systemId: string; role: string; personId: string; name: string; email: string | null };
export type StatusUpdate = {
  id: string;
  systemId: string;
  status: "operational" | "degraded" | "outage" | "maintenance";
  message: string;
  authorLabel: string;
  createdAt: string;
};
export type CurrentStatus = Pick<StatusUpdate, "id" | "status" | "message" | "authorLabel" | "createdAt">;
export type System = {
  id: string;
  name: string;
  kind: "system" | "service";
  vendorId: string | null;
  vendor: string | null;
  statusPageUrl: string | null;
  currentStatus?: CurrentStatus | null;
  category: string | null;
  description: string | null;
  url: string | null;
  lifecycle: string;
  criticality: string;
  isPlatform: boolean;
  supportKind: "email" | "form" | null;
  supportContact: string | null;
  supportTeamId: string | null;
  updatedAt: string;
  owners?: Owner[];
  artifactCount?: number;
  useCaseCount?: number;
};
export type SystemDetail = System & {
  hasUploadedLogo: boolean;
  owners: Owner[];
  useCases: UseCase[];
  artifacts: Artifact[];
  supportTeam: { id: string; name: string } | null;
  vendorRecord: Pick<Vendor, "id" | "name" | "website" | "statusPageUrl" | "securityUrl" | "contactName" | "contactEmail" | "contactPhone"> | null;
  effectiveStatusPageUrl: string | null;
  updates: StatusUpdate[];
  incidents: { id: string; title: string; severity: string; status: string; occurredOn: string | null; impact: string; vendorResponse: string | null }[];
  /** Admins and this system's owners can change it; only admins can delete it. */
  canEdit: boolean;
  canDelete: boolean;
};
export type CatalogSystem = { name: string; vendor: string; category: string; url: string; inPatch: boolean };
export type CatalogVendor = { id: string | null; name: string; systemCount: number; own: boolean };
export type Catalog = { categories: string[]; systems: CatalogSystem[]; vendors: CatalogVendor[] };
export type Vendor = {
  id: string;
  name: string;
  website: string | null;
  statusPageUrl: string | null;
  securityUrl: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  notes: string | null;
  systemCount?: number;
  openIncidentCount?: number;
};
export type VendorDetail = Vendor & {
  canEdit: boolean;
  systems: { id: string; name: string; kind: "system" | "service"; lifecycle: string; criticality: string; currentStatus: CurrentStatus | null }[];
  incidents: { id: string; title: string; severity: string; status: string; occurredOn: string | null }[];
};
export type Incident = {
  id: string;
  title: string;
  description: string | null;
  severity: string;
  status: string;
  occurredOn: string | null;
  vendorId: string | null;
  sourceUrl: string | null;
  references: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  vendorName?: string | null;
  systemCount?: number;
  affectedCount?: number;
  unknownCount?: number;
};
export type IncidentImpact = {
  id: string;
  systemId: string;
  systemName: string;
  systemKind: "system" | "service";
  criticality: string;
  impact: string;
  vendorResponse: string | null;
  notes: string | null;
  updatedAt: string;
  canEdit: boolean;
};
export type IncidentDetail = Incident & {
  vendor: { id: string; name: string; statusPageUrl: string | null; securityUrl: string | null } | null;
  canEdit: boolean;
  canAddImpact: boolean;
  impacts: IncidentImpact[];
};
export type ConnectedApp = {
  id: string;
  name: string;
  uri: string | null;
  verifiedDomain: string | null;
  access: "read" | "write";
  connectedAt: string;
  lastActiveAt: string | null;
};
export type UseCase = {
  id: string;
  title: string;
  description: string | null;
  businessValue: string | null;
  status: string;
  reviewStatus: "pending" | "approved" | "declined";
  reviewNote?: string | null;
  /** Detail responses only. */
  submittedBy?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
  canReview?: boolean;
  isAuthor?: boolean;
  teamId: string | null;
  teamName?: string | null;
  systems?: { id: string; name: string }[];
  artifacts?: { id: string; name: string; type: string }[];
};
export type Artifact = {
  id: string;
  systemId: string;
  reviewStatus: "pending" | "approved" | "declined";
  reviewNote?: string | null;
  /** Detail responses only. */
  submittedBy?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
  canReview?: boolean;
  isAuthor?: boolean;
  name: string;
  type: string;
  description: string | null;
  externalUrl: string | null;
  externalId: string | null;
  environment: string | null;
  status: string;
  ownerId: string | null;
  systemName?: string;
  ownerName?: string | null;
  useCases?: { id: string; title: string; status: string }[];
};
/** member: can sign in; invited: invitation pending; none: named in the catalog only. */
export type PatchAccess = "member" | "invited" | "none";
export type Person = {
  access?: PatchAccess;
  id: string;
  name: string;
  email: string | null;
  title: string | null;
  teamId: string | null;
  teamName?: string | null;
};
export type PersonDetail = Person & {
  systems: (System & { ownershipId: string; role: string })[];
  artifacts: Artifact[];
};
export type Team = { id: string; name: string; description: string | null; peopleCount?: number; useCaseCount?: number };
export type TeamDetail = Team & { people: Person[]; useCases: UseCase[] };
export type AuditEvent = {
  id: string;
  actorLabel: string | null;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
};
export type SearchHit = { type: "system" | "use_case" | "artifact" | "person" | "vendor" | "incident"; id: string; title: string; subtitle: string | null };
export type ApiToken = {
  id: string;
  name: string;
  prefix: string;
  scope: "read" | "write";
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  token?: string;
};

// AI governance
export type Me = {
  orgId: string;
  org: { id: string; name: string; slug: string };
  /** Parts of Patch this org has on. */
  features: Features;
  role: string;
  actor: { userId: string; label: string };
  isCouncil: boolean;
  /** Org role owner or admin. */
  isAdmin: boolean;
  /** Systems the caller is named an owner of. */
  ownedSystemIds: string[];
};
export type CouncilStage = {
  id: string;
  name: string;
  description: string | null;
  position: number;
  rule: string;
  minTier: string;
  members: { userId: string; name: string; email: string }[];
};
export type AiRequest = {
  id: string;
  title: string;
  vendor: string | null;
  url: string | null;
  kind: string;
  systemId: string | null;
  teamId: string | null;
  requesterUserId: string | null;
  capability: string;
  businessCase: string;
  dataDescription: string | null;
  expectedUsers: number | null;
  estimatedCost: string | null;
  personalData: boolean;
  confidentialData: boolean;
  writeAccess: boolean;
  autonomous: boolean;
  customerFacing: boolean;
  peopleDecisions: boolean;
  trainsOnData: string;
  riskTier: string;
  status: string;
  conditions: string | null;
  resultSystemId: string | null;
  submittedAt: string;
  decidedAt: string | null;
  requesterName: string | null;
  teamName: string | null;
  systemName: string | null;
  currentStep?: string | null;
  awaitingMe?: boolean;
};
export type AiRequestDetail = AiRequest & {
  resultSystem: { id: string; name: string } | null;
  risk: { tier: string; reasons: string[] };
  steps: {
    id: string;
    name: string;
    rule: string;
    status: string;
    position: number;
    completedAt: string | null;
    reviewers: { userId: string; name: string }[];
    /** User ids that approved the step in its current round. */
    approvedBy: string[];
  }[];
  events: { id: string; type: string; actorLabel: string; comment: string | null; conditions: string | null; stepId: string | null; createdAt: string }[];
  permissions: { canDecide: boolean; alreadyApproved: boolean; canEdit: boolean; canWithdraw: boolean };
};
export type AiInventory = {
  tools: {
    systemId: string;
    name: string;
    vendor: string | null;
    lifecycle: string;
    riskTier: string;
    approvedAt: string | null;
    reviewDueAt: string | null;
    reviewOverdue: boolean;
    capabilities: { approved: number; restricted: number; prohibited: number };
    latestUsage: { recordedOn: string; activeUsers: number; licensedSeats: number | null } | null;
    adoptionRate: number | null;
    teams: { adopted: number; piloting: number; total: number };
  }[];
  summary: {
    tools: number;
    approvedCapabilities: number;
    openRequests: number;
    decidedRequests: number;
    avgDaysToDecision: number | null;
    averageAdoption: number | null;
    reviewsOverdue: number;
  };
};
export type AiDetails = {
  canEdit: boolean;
  profile: {
    riskTier: string;
    approvedAt: string | null;
    reviewDueAt: string | null;
    targetUsers: number | null;
    conditions: string | null;
    notes: string | null;
  } | null;
  capabilities: { id: string; name: string; status: string; notes: string | null; requestId: string | null }[];
  usage: { id: string; recordedOn: string; activeUsers: number; licensedSeats: number | null }[];
  adoptionRate: number | null;
  rollouts: { teamId: string; teamName: string; status: string; adoptedAt: string | null }[];
  requests: { id: string; title: string; capability: string; status: string; submittedAt: string }[];
};
