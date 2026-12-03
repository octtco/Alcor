import dns from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata",
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    acc = (acc << 8) | n;
  }
  return acc >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, private RFC1918,
 * link-local, cloud metadata, CGNAT, multicast, or unspecified ranges.
 */
export function isPrivateOrLocalIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  const family = net.isIP(ip);
  if (family === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    return (
      inCidr4(n, "0.0.0.0", 8) || // Unspecified
      inCidr4(n, "10.0.0.0", 8) || // RFC1918
      inCidr4(n, "100.64.0.0", 10) || // CGNAT
      inCidr4(n, "127.0.0.0", 8) || // Loopback
      inCidr4(n, "169.254.0.0", 16) || // Link-local & cloud metadata
      inCidr4(n, "172.16.0.0", 12) || // RFC1918
      inCidr4(n, "192.168.0.0", 16) || // RFC1918
      inCidr4(n, "224.0.0.0", 4) || // Multicast
      inCidr4(n, "240.0.0.0", 4) // Reserved
    );
  }

  if (family === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("ff")) {
      return true;
    }
    // IPv4-mapped IPv6 address (dotted form: ::ffff:127.0.0.1)
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (v4Mapped) {
      return isPrivateOrLocalIp(v4Mapped[1]!);
    }
    // IPv4-mapped IPv6 address normalized by WHATWG URL parser (hex form: ::ffff:7f00:1)
    const v4HexMapped = /^(?:::|0:0:0:0:0:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
    if (v4HexMapped) {
      const hi = parseInt(v4HexMapped[1]!, 16);
      const lo = parseInt(v4HexMapped[2]!, 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrLocalIp(dotted);
    }
    return false;
  }

  return true;
}

export interface SsrfCheckOptions {
  resolveDns?: (hostname: string) => Promise<string[]>;
  skipDnsLookup?: boolean;
}

/**
 * Validates that an outbound URL is strictly http(s) and does NOT target localhost,
 * private networks, metadata services, or DNS records resolving to local/private IPs (v5.4 Section 9.3).
 */
export async function assertSafeExternalUrl(rawUrl: string, options: SsrfCheckOptions = {}): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked non-HTTP(S) URL protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Blocked access to local/internal hostname: ${host}`);
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrLocalIp(host)) {
      throw new Error(`Blocked SSRF attempt to private/loopback IP: ${host}`);
    }
    return parsed;
  }

  if (!options.skipDnsLookup) {
    const ips = options.resolveDns
      ? await options.resolveDns(host)
      : (await dns.lookup(host, { all: true })).map((r) => r.address);

    if (ips.length === 0) {
      throw new Error(`DNS resolution returned no addresses for ${host}`);
    }
    for (const ip of ips) {
      if (isPrivateOrLocalIp(ip)) {
        throw new Error(`Blocked SSRF: hostname '${host}' resolved to private/local IP ${ip}`);
      }
    }
  }

  return parsed;
}
