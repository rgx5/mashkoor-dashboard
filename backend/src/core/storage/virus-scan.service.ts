import { Injectable, Logger } from "@nestjs/common";
import { connect } from "node:net";
import { AppConfig } from "../config/app-config.service";

export type ScanResult = { clean: true } | { clean: false; threat: string };

/** The scanner could not give an answer. The caller must treat the file as not safe. */
export class ScannerUnavailableError extends Error {}

const CHUNK = 64 * 1024;

/**
 * Checks a file with ClamAV's daemon over its INSTREAM protocol (length-prefixed chunks, a zero-length chunk to finish).
 * Fails closed: when scanning is on and the daemon does not answer, the file is not accepted.
 */
@Injectable()
export class VirusScanService {
  private readonly logger = new Logger("VirusScan");
  private readonly mode: "clamav" | "off";

  constructor(private readonly config: AppConfig) {
    this.mode = config.get("DOCUMENT_SCAN") ?? (config.get("NODE_ENV") === "production" ? "clamav" : "off");
    if (this.mode === "off" && config.get("NODE_ENV") === "production") this.logger.warn("DOCUMENT_SCAN is off in production: files customers send are not checked for viruses");
  }

  get enabled() {
    return this.mode === "clamav";
  }

  async scan(data: Buffer): Promise<ScanResult> {
    if (!this.enabled) return { clean: true };
    return scanWithClamd(data, this.config.get("CLAMAV_HOST"), this.config.get("CLAMAV_PORT"));
  }
}

export function scanWithClamd(data: Buffer, host: string, port: number, timeoutMs = 20_000): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    let reply = "";
    const fail = (why: string) => {
      socket.destroy();
      reject(new ScannerUnavailableError(why));
    };
    socket.setTimeout(timeoutMs, () => fail("The virus scanner took too long to answer"));
    socket.on("error", (error) => fail(`The virus scanner could not be reached: ${error.message}`));
    socket.on("data", (chunk) => (reply += chunk.toString("utf8")));
    socket.on("close", () => {
      const text = reply.replace(/\0/g, "").trim();
      if (/\bOK$/.test(text)) return resolve({ clean: true });
      const found = text.match(/:\s*(.+?)\s+FOUND$/);
      if (found) return resolve({ clean: false, threat: found[1]! });
      reject(new ScannerUnavailableError(`The virus scanner gave an unexpected answer: ${text || "nothing"}`));
    });
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      for (let at = 0; at < data.length; at += CHUNK) {
        const part = data.subarray(at, at + CHUNK);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(part.length);
        socket.write(Buffer.concat([size, part]));
      }
      socket.write(Buffer.alloc(4));
    });
  });
}
