import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A relay in front of the server under test that can hold one server
 * action, as a slow connection does: for tests of a page that closes with a
 * save on its way. Playwright's own interception (page.route) can't be used
 * there: it pauses every request of the page, and drops those a closing
 * page has just sent, the keepalive one the test is about among them.
 *
 * The browser opens the pages at `origin`; the server is shown its own
 * address (Host and Origin), which its same-site checks ask for.
 */
export interface HeldAction {
  /** The browser has sent it. */
  sent(): boolean;
  /** What the server answered, once released; the page is never told. */
  serverStatus(): number | null;
  /** Lets it reach the server. */
  release(): void;
  /** Drops the page's connection, with no answer. */
  finish(): void;
}

export async function startRelay(serverPort: number) {
  const server = `localhost:${serverPort}`;
  let next: { marker: string; onSent: () => void; onStatus: (status: number) => void; released: Promise<void>; finished: Promise<void> } | null = null;

  const relay = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      const held = next && req.method === "POST" && req.headers["next-action"] && body.toString("utf8").includes(next.marker) ? next : null;
      if (held) {
        next = null;
        held.onSent();
        await held.released;
      }
      const headers = { ...req.headers, host: server, ...(req.headers.origin ? { origin: `http://${server}` } : {}) };
      const upstream = http.request({ host: "localhost", port: serverPort, method: req.method, path: req.url, headers }, async (answer) => {
        if (held) {
          answer.resume();
          held.onStatus(answer.statusCode ?? 0);
          await held.finished;
          res.destroy();
          return;
        }
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      upstream.end(body);
    });
  });
  await new Promise<void>((ready) => relay.listen(0, ready));

  return {
    origin: `http://localhost:${(relay.address() as AddressInfo).port}`,
    /** Holds the next server action whose body holds `marker`. */
    hold(marker: string): HeldAction {
      let sent = false;
      let status: number | null = null;
      let release!: () => void;
      let finish!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const finished = new Promise<void>((resolve) => (finish = resolve));
      next = { marker, onSent: () => (sent = true), onStatus: (s) => (status = s), released, finished };
      return { sent: () => sent, serverStatus: () => status, release, finish };
    },
    async close() {
      relay.closeAllConnections();
      await new Promise<void>((done) => relay.close(() => done()));
    },
  };
}
