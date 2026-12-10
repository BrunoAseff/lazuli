import { describe, expect, it } from "vitest";

import { clientIp } from "./client-ip.ts";

describe("clientIp", () => {
  const request = (headers: Record<string, string | string[] | undefined>) => ({
    headers,
    ip: "10.0.0.1",
  });

  it("uses the socket peer when no edge header is configured", () => {
    expect(clientIp(request({ "x-real-ip": "203.0.113.9" }), undefined)).toBe("10.0.0.1");
  });

  it("reads the configured edge header", () => {
    expect(clientIp(request({ "x-real-ip": "203.0.113.9" }), "x-real-ip")).toBe("203.0.113.9");
    expect(clientIp(request({ "x-real-ip": "2001:db8::1" }), "x-real-ip")).toBe("2001:db8::1");
  });

  it("never trusts X-Forwarded-For when another header is configured", () => {
    expect(clientIp(request({ "x-forwarded-for": "198.51.100.7" }), "x-real-ip")).toBe("10.0.0.1");
  });

  it("falls back to the peer when the header is missing or not an address", () => {
    expect(clientIp(request({}), "x-real-ip")).toBe("10.0.0.1");
    expect(clientIp(request({ "x-real-ip": "not-an-ip" }), "x-real-ip")).toBe("10.0.0.1");
  });
});
