import { isIP } from "node:net";

/**
 * The visitor's address for rate limits: the value the hosting edge wrote into `header` (Railway's
 * x-real-ip, which the edge overwrites), else the socket's peer. A missing or malformed header falls
 * back to the peer instead of trusting whatever text a client sent.
 */
export const clientIp = (
  request: { headers: Record<string, string | string[] | undefined>; ip: string },
  header: string | undefined,
) => {
  if (!header) return request.ip;
  const raw = request.headers[header];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim();
  return value && isIP(value) ? value : request.ip;
};
