import { createServer, type Server } from "node:net";
import { scanWithClamd, ScannerUnavailableError } from "./virus-scan.service";

/** A stand-in for clamd: reads the INSTREAM framing and answers the way the real daemon does. */
function fakeClamd(answerFor: (bytes: Buffer) => string): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        const start = buf.indexOf("zINSTREAM\0");
        if (start < 0) return;
        let at = start + 10;
        const body: Buffer[] = [];
        for (;;) {
          if (buf.length < at + 4) return;
          const size = buf.readUInt32BE(at);
          if (size === 0) break;
          if (buf.length < at + 4 + size) return;
          body.push(buf.subarray(at + 4, at + 4 + size));
          at += 4 + size;
        }
        socket.end(`${answerFor(Buffer.concat(body))}\0`);
      });
    }).listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port }));
  });
}

describe("virus scan (clamd protocol)", () => {
  it("passes a clean file, including one bigger than a chunk", async () => {
    const { server, port } = await fakeClamd(() => "stream: OK");
    try {
      expect(await scanWithClamd(Buffer.alloc(200_000, 1), "127.0.0.1", port)).toEqual({ clean: true });
    } finally {
      server.close();
    }
  });

  it("sends every byte and reports what was found", async () => {
    let seen = 0;
    const { server, port } = await fakeClamd((bytes) => {
      seen = bytes.length;
      return bytes.toString().includes("EICAR") ? "stream: Eicar-Test-Signature FOUND" : "stream: OK";
    });
    try {
      expect(await scanWithClamd(Buffer.from("X5O!P%@AP EICAR"), "127.0.0.1", port)).toEqual({ clean: false, threat: "Eicar-Test-Signature" });
      expect(seen).toBe(15);
    } finally {
      server.close();
    }
  });

  it("refuses the file when the scanner cannot be reached or answers oddly", async () => {
    await expect(scanWithClamd(Buffer.from("x"), "127.0.0.1", 9, 500)).rejects.toBeInstanceOf(ScannerUnavailableError);
    const { server, port } = await fakeClamd(() => "stream: ERROR");
    try {
      await expect(scanWithClamd(Buffer.from("x"), "127.0.0.1", port)).rejects.toBeInstanceOf(ScannerUnavailableError);
    } finally {
      server.close();
    }
  });
});
