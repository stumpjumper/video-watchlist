import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isTrustedAddress, refuseUntrusted } from './access';

describe('isTrustedAddress', () => {
  it('lets in this Mac and the tailnet', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.104.14.6', '::ffff:100.96.220.86', '100.64.0.1', '100.127.255.254', 'fd7a:115c:a1e0::1']) {
      assert.equal(isTrustedAddress(a), true, a);
    }
  });

  it('keeps out the local network and everything else', () => {
    for (const a of ['192.168.1.50', '::ffff:192.168.1.50', '10.0.0.5', '172.17.0.2', '100.63.255.255', '100.128.0.1', '8.8.8.8', 'fe80::1', 'fd00::1', '', undefined]) {
      assert.equal(isTrustedAddress(a), false, String(a));
    }
  });
});

describe('refuseUntrusted', () => {
  it('drops the connection before a request is handled', async () => {
    let handled = 0, trusted = false;
    const server = http.createServer((_q, r) => { handled++; r.end('ok'); });
    refuseUntrusted(server, () => trusted);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      await assert.rejects(fetch(url));
      assert.equal(handled, 0);
      trusted = true;
      assert.equal((await fetch(url)).status, 200);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
