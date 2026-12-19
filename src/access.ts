// The app has no login. The HTTPS listener binds every interface, so the source
// address is what keeps the local network out: only this Mac and the tailnet get
// in. Public /feed traffic arrives from condor, which is on the tailnet.

import { BlockList, isIPv4, type Server } from 'net';

const trusted = new BlockList();
trusted.addSubnet('127.0.0.0', 8, 'ipv4');
trusted.addAddress('::1', 'ipv6');
trusted.addSubnet('100.64.0.0', 10, 'ipv4');           // Tailscale IPv4
trusted.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');     // Tailscale IPv6

export function isTrustedAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:(?=\d+\.)/i, '');
  return trusted.check(a, isIPv4(a) ? 'ipv4' : 'ipv6');
}

/** Drop other connections before TLS, so no route has to remember to check. */
export function refuseUntrusted(server: Server, isTrusted = isTrustedAddress): void {
  const logged = new Set<string>();
  server.prependListener('connection', socket => {
    const addr = socket.remoteAddress;
    if (isTrusted(addr)) return;
    socket.destroy();
    if (addr && !logged.has(addr) && logged.size < 100) {
      logged.add(addr);
      console.warn('[access] refused a connection from', addr);
    }
  });
}
