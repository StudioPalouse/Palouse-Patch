import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * GET a public HTTPS URL on behalf of the server, for things like site icons.
 * Links come from users, so this must never become a way to reach Patch's own
 * network: only https on port 443, and every address a host resolves to (on
 * every connection, so redirects and DNS rebinding are covered) must be
 * public. Responses are size- and time-limited.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  // Unspecified, loopback and IPv4-compatible.
  ["::", 96],
  // Forms that carry an IPv4 address: translated, NAT64, Teredo and 6to4.
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["2002::", 16],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/** True for addresses Patch must never connect to on a user's behalf. */
export function isPrivateAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    // IPv4-mapped (::ffff:10.0.0.1): judge the IPv4 address inside.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1]!, "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true;
}

class Refused extends Error {}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
function publicLookup(hostname: string, options: { all?: boolean; family?: number }, cb: LookupCb) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return cb(new Refused(`${hostname} is not a public address`), "");
    if (options.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

export type SafeResponse = { status: number; url: string; contentType: string; body: Buffer };

export async function safeGet(
  url: string,
  { maxBytes = 512 * 1024, timeoutMs = 5000, accept = "*/*", redirects = 3 }: { maxBytes?: number; timeoutMs?: number; accept?: string; redirects?: number } = {},
): Promise<SafeResponse> {
  const target = new URL(url);
  if (target.protocol !== "https:" || (target.port && target.port !== "443")) throw new Refused("Only https on port 443");
  if (target.username || target.password) throw new Refused("No credentials in URLs");
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isPrivateAddress(host)) throw new Refused(`${host} is not a public address`);

  const res = await new Promise<SafeResponse & { location?: string }>((resolve, reject) => {
    const req = request(
      target,
      {
        method: "GET",
        lookup: publicLookup as never,
        timeout: timeoutMs,
        headers: { accept, "user-agent": "Patch (site icon fetcher)" },
      },
      (r) => {
        const chunks: Buffer[] = [];
        let size = 0;
        r.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new Refused("Response too large"));
            return;
          }
          chunks.push(c);
        });
        r.on("end", () =>
          resolve({
            status: r.statusCode ?? 0,
            url: target.toString(),
            contentType: String(r.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(),
            body: Buffer.concat(chunks),
            location: r.headers.location,
          }),
        );
        r.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Refused("Timed out")));
    req.on("error", reject);
    req.end();
  });

  if (res.status >= 300 && res.status < 400 && res.location) {
    if (redirects <= 0) throw new Refused("Too many redirects");
    return safeGet(new URL(res.location, target).toString(), { maxBytes, timeoutMs, accept, redirects: redirects - 1 });
  }
  const { location: _l, ...rest } = res;
  return rest;
}
