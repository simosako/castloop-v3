import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { open, unlink } from "node:fs/promises";
import { UsageError } from "./errors";

export const limits = { rss: 16 * 2**20, cover: 20 * 2**20, audio: 2**30, total: 64 * 2**30 };
export type Transport = (url: URL, address: string) => Promise<Response>;
export type Resolver = (host: string) => Promise<string[]>;

export function publicAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    // Global unicast only, excluding special-use, documentation and transition networks.
    const [a, b] = new URL("http://[" + ip + "]").hostname.slice(1,-1).split(":").map(n => parseInt(n || "0", 16));
    return a >= 0x2000 && a < 0x4000 && a !== 0x2002 && !(a === 0x2001 && (b < 0x200 || b === 0xdb8))
      && (a & 0xfff0) !== 0x3ff0;
  }
  if (isIP(ip) !== 4) return false;
  const [a,b,c] = ip.split(".").map(Number);
  return !([0,10,127].includes(a) || a >= 224 || a === 100 && b >= 64 && b <= 127 ||
    a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
    a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99) ||
    a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
}

const resolve: Resolver = async host => (await lookup(host, { all: true, family: 0 })).map(r => r.address);
const connect: Transport = (url, address) => {
  const pinned = new URL(url);
  pinned.hostname = isIP(address) === 6 ? "[" + address + "]" : address;
  return fetch(pinned, { headers: { Host: url.host }, tls: { serverName: url.hostname.replace(/^\[|\]$/g,"") },
    proxy: false, redirect: "manual", keepalive: false, signal: AbortSignal.timeout(30 * 60 * 1000) });
};

export async function publicResponse(source: string, transport = connect, resolver = resolve, check?: (url: URL) => void) {
  if (!URL.canParse(source)) throw new UsageError("Expected an absolute RSS or media URL");
  let url = new URL(source);
  for (let hop = 0; hop <= 5; hop++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new UsageError("Expected a public HTTP(S) URL without credentials");
    check?.(url);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : await resolver(host);
    if (!addresses.length || !addresses.every(publicAddress)) throw new UsageError("Blocked nonpublic address for " + host);
    const response = await transport(url, addresses.find(ip => isIP(ip) === 4) ?? addresses[0]);
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301,302,303,307,308].includes(response.status)) throw Error("Download returned HTTP " + response.status);
    url = new URL(location, url);
  }
  throw new UsageError("Exceeded five redirects");
}

export class Downloads {
  used = 0;
  constructor(readonly max = limits.total, readonly request = publicResponse) {}
  retain(size: number) {
    if (this.used + size > this.max) throw new UsageError("Exceeded --max-download-bytes " + this.max);
    this.used += size;
  }

  async receive(source: string, temporary: string, limit: number) {
    const file = await open(temporary, "wx", 0o600);
    let size = 0;
    try {
      const response = await this.request(source);
      if (!response.body) throw Error("Missing response body");
      for await (const chunk of response.body) {
        if (size + chunk.length > limit) throw new UsageError("Exceeded download limit of " + limit + " bytes");
        this.retain(chunk.length);
        size += chunk.length;
        await file.writeFile(chunk);
      }
      if (!size) throw Error("Empty download");
      return size;
    } catch (error) {
      this.used -= size;
      await file.close();
      await unlink(temporary);
      throw error;
    } finally { await file.close(); }
  }
}
