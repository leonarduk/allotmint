import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The suite-wide guard lives in src/setupTests.ts (#11512). A real server on an
// ephemeral port stands in for a developer's local backend.
describe('unit test network guard', () => {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end('{}');
  });
  let url = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/owners`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it.each([
    ['a string', () => fetch(url)],
    ['a URL', () => fetch(new URL(url))],
    ['a Request', () => fetch(new Request(url))],
  ])(
    'rejects an unmocked request made with %s without reaching the server',
    async (_, send) => {
      await expect(send()).rejects.toThrow(
        `Unmocked network request in a unit test: GET ${url}`
      );
      expect(hits).toBe(0);
    }
  );

  it('names the request method', async () => {
    await expect(fetch(url, { method: 'POST' })).rejects.toThrow(`POST ${url}`);
    expect(hits).toBe(0);
  });

  it('answers the runtime config asset with a 404', async () => {
    const response = await fetch('/config.json');

    expect(response.status).toBe(404);
  });
});
