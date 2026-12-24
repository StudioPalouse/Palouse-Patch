import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { createApp as CreateApp } from "../src/server/app.ts";

// Better Auth only limits requests in production and reads NODE_ENV when it is
// first imported, so the app is imported after the environment is set.
describe("sign-in rate limits with PATCH_CLIENT_IP_HEADER", () => {
  let app: ReturnType<typeof CreateApp>;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PATCH_CLIENT_IP_HEADER", "Fly-Client-IP");
    const { createApp } = await import("../src/server/app.ts");
    app = createApp();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  const signIn = async (ip: string, forwardedFor = `${ip}, 203.0.113.250`) => {
    const res = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "fly-client-ip": ip,
        // Fly's proxy adds its own address, so this header holds two.
        "x-forwarded-for": forwardedFor,
      },
      body: JSON.stringify({ email: "nobody@example.com", password: "a-wrong-password" }),
    });
    return res.status;
  };

  it("limits one visitor without locking out the others", async () => {
    for (let i = 0; i < 3; i++) expect(await signIn("198.51.100.1")).toBe(401);
    expect(await signIn("198.51.100.1")).toBe(429);
    expect(await signIn("198.51.100.2")).toBe(401);
  });

  it("ignores a faked x-forwarded-for", async () => {
    for (let i = 0; i < 3; i++) expect(await signIn("198.51.100.3", `192.0.2.${i}`)).toBe(401);
    expect(await signIn("198.51.100.3", "192.0.2.9")).toBe(429);
  });
});
