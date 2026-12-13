import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { db } from "../src/db/client.ts";
import { siteIcons } from "../src/db/schema.ts";
import { createApiToken } from "../src/core/tokens.ts";
import * as systems from "../src/core/systems.ts";
import { iconCandidates, iconForUrl, setIconFetcher, setSystemLogo, removeSystemLogo, siteIcon, sniffImage, systemLogo, type Fetched } from "../src/core/site-icons.ts";
import { isPrivateAddress, safeGet } from "../src/server/safe-fetch.ts";
import { joinOrg, makeOrg } from "./helpers.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
const ICO = Buffer.concat([Buffer.from([0, 0, 1, 0]), Buffer.alloc(20)]);
const dataUrl = (b: Buffer, type = "image/png") => `data:${type};base64,${b.toString("base64")}`;

/** A pretend web: pages and files by URL, counting requests. */
function fakeWeb(files: Record<string, { type: string; body: Buffer | string }>) {
  const calls: string[] = [];
  const fetcher = async (url: string): Promise<Fetched> => {
    calls.push(url);
    const f = files[url];
    if (!f) return { status: 404, url, contentType: "text/html", body: Buffer.from("") };
    return { status: 200, url, contentType: f.type, body: Buffer.isBuffer(f.body) ? f.body : Buffer.from(f.body) };
  };
  return { fetcher, calls };
}

const uniqueDomain = () => `icons-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.example`;

afterEach(() => setIconFetcher(undefined));

describe("fetching safely", () => {
  it("knows private and reserved addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("refuses anything but public https on port 443", async () => {
    await expect(safeGet("http://example.com/")).rejects.toThrow(/https/);
    await expect(safeGet("https://example.com:8443/")).rejects.toThrow(/443/);
    await expect(safeGet("https://127.0.0.1/")).rejects.toThrow(/public/);
    await expect(safeGet("https://[::1]/")).rejects.toThrow(/public/);
    await expect(safeGet("https://169.254.169.254/latest/meta-data")).rejects.toThrow(/public/);
    // A name that resolves to loopback is caught at connect time.
    await expect(safeGet("https://localhost/")).rejects.toThrow(/public/);
  });
});

describe("site icons", () => {
  it("tells real image types from their bytes, and refuses SVG with script", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(ICO)).toBe("image/x-icon");
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe("image/svg+xml");
    expect(sniffImage(Buffer.from("<svg><script>alert(1)</script></svg>"))).toBeNull();
    expect(sniffImage(Buffer.from("<html>not an image</html>"))).toBeNull();
  });

  it("prefers a crisp declared icon, resolves relative links, and ends with /favicon.ico", () => {
    const html = `
      <link rel="icon" href="/small.png" sizes="16x16">
      <link rel="apple-touch-icon" href="/touch.png">
      <link rel="icon" type="image/png" sizes="192x192" href="https://cdn.example.com/big.png">
      <link rel="stylesheet" href="/site.css">
      <link rel="icon" href="http://insecure.example.com/x.png">`;
    expect(iconCandidates(html, "https://www.example.com/home")).toEqual([
      "https://cdn.example.com/big.png",
      "https://www.example.com/touch.png",
      "https://www.example.com/small.png",
      "https://www.example.com/favicon.ico",
    ]);
  });

  it("fetches once per domain and remembers failures", async () => {
    const good = uniqueDomain();
    const bad = uniqueDomain();
    const web = fakeWeb({
      [`https://${good}/`]: { type: "text/html", body: `<link rel="icon" href="/logo.png" sizes="64x64">` },
      [`https://${good}/logo.png`]: { type: "image/png", body: PNG },
    });
    setIconFetcher(web.fetcher);
    expect(await siteIcon(db, good)).toMatchObject({ contentType: "image/png" });
    expect(await siteIcon(db, good)).toMatchObject({ contentType: "image/png" });
    expect(web.calls.filter((u) => u.includes(good))).toHaveLength(2);

    expect(await siteIcon(db, bad)).toBeNull();
    const tries = web.calls.length;
    expect(await siteIcon(db, bad)).toBeNull();
    expect(web.calls).toHaveLength(tries);

    // A stale failure is tried again.
    await db.update(siteIcons).set({ fetchedAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(siteIcons.domain, bad));
    await siteIcon(db, bad);
    expect(web.calls.length).toBeGreaterThan(tries);
  });

  it("uses an uploaded logo first, else the link's icon, else the vendor's website", async () => {
    const ctx = await makeOrg("owner");
    const site = uniqueDomain();
    const vendorSite = uniqueDomain();
    setIconFetcher(
      fakeWeb({
        [`https://${site}/favicon.ico`]: { type: "image/x-icon", body: ICO },
        [`https://${vendorSite}/favicon.ico`]: { type: "image/png", body: PNG },
      }).fetcher,
    );
    const withLink = await systems.createSystem(ctx, { name: "Linked", url: `https://${site}/app` });
    expect((await systemLogo(ctx, withLink.id))?.contentType).toBe("image/x-icon");

    await setSystemLogo(ctx, withLink.id, { dataUrl: dataUrl(PNG) });
    expect((await systemLogo(ctx, withLink.id))?.contentType).toBe("image/png");
    expect((await systems.getSystem(ctx, withLink.id)).hasUploadedLogo).toBe(true);
    await removeSystemLogo(ctx, withLink.id);
    expect((await systemLogo(ctx, withLink.id))?.contentType).toBe("image/x-icon");

    const sys = await systems.createSystem(ctx, { name: "Unlinked", vendor: `Vendor ${site}` });
    expect(await systemLogo(ctx, sys.id)).toBeNull();
  });

  it("only uploads small raster images, by admins and owners", async () => {
    const admin = await makeOrg("owner");
    const member = await joinOrg(admin, "member");
    const sys = await systems.createSystem(admin, { name: "Thing" });
    await expect(setSystemLogo(member, sys.id, { dataUrl: dataUrl(PNG) })).rejects.toMatchObject({ status: 403 });
    await expect(setSystemLogo(admin, sys.id, { dataUrl: dataUrl(Buffer.from("<svg></svg>"), "image/svg+xml") })).rejects.toMatchObject({ status: 400 });
    await expect(setSystemLogo(admin, sys.id, { dataUrl: dataUrl(Buffer.concat([PNG, Buffer.alloc(300 * 1024)])) })).rejects.toMatchObject({ status: 400 });
    await expect(setSystemLogo(admin, sys.id, { dataUrl: "nope" })).rejects.toMatchObject({ status: 400 });
  });

  it("only fetches icons for catalog domains or ones the org uses", async () => {
    const ctx = await makeOrg("owner");
    const web = fakeWeb({});
    setIconFetcher(web.fetcher);
    expect(await iconForUrl(ctx, "https://some-random-site.example/")).toBeNull();
    expect(web.calls).toEqual([]);
    await iconForUrl(ctx, "https://slack.com/");
    expect(web.calls[0]).toBe("https://slack.com/");
  });

  it("serves logos with a locked-down content policy, and 404s without one", async () => {
    const app = createApp();
    setIconFetcher(undefined);
    const ctx = await makeOrg("owner");
    const { token } = await createApiToken(ctx, { name: "t" });
    const sys = await systems.createSystem(ctx, { name: "Plain" });
    const get = () => app.request(`/api/v1/systems/${sys.id}/logo`, { headers: { authorization: `Bearer ${token}` } });
    expect((await get()).status).toBe(404);
    await setSystemLogo(ctx, sys.id, { dataUrl: dataUrl(PNG) });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });
});
