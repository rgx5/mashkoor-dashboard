import { Injectable } from "@nestjs/common";

/**
 * Makes sure a piece of scheduled work does not overlap itself. Mashkoor runs as a single copy of the API, so keeping
 * track in memory is enough: a job that is still running when its next turn comes is skipped.
 */
@Injectable()
export class LeaseService {
  private readonly running = new Set<string>();

  /** The names (starting with `prefix`) of the jobs running right now. */
  async held(prefix = ""): Promise<string[]> {
    return [...this.running].filter((n) => n.startsWith(prefix));
  }

  /** Runs `job` unless the same `name` is already running; otherwise does nothing and says so. */
  async runExclusive<T>(name: string, job: () => Promise<T>, _ttlMs?: number): Promise<{ ran: true; value: T } | { ran: false }> {
    if (this.running.has(name)) return { ran: false };
    this.running.add(name);
    try {
      return { ran: true, value: await job() };
    } finally {
      this.running.delete(name);
    }
  }
}
