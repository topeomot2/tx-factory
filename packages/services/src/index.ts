import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DockerComposeEnvironment, Wait } from "testcontainers";

/** Connection details for the services a test run can use. */
export interface RunningServices {
  databaseUrl: string;
  /** Where the api sends email: Mailpit's SMTP port. */
  smtpUrl: string;
  /** Mailpit's HTTP API, where tests read the emails that were sent. */
  mailpitUrl: string;
  /** Stops and removes everything `startServices` started. */
  stop(): Promise<void>;
}

/** The nearest folder at or above `from` that holds `compose.yaml`. */
function composeRoot(from: string): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, "compose.yaml"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`No compose.yaml found in ${from} or above it`);
    }
    dir = parent;
  }
}

/**
 * Starts the services in `compose.yaml` for tests, each on a free port, and
 * returns how to reach them. Every call gets its own throwaway containers.
 *
 * If `DATABASE_URL`, `SMTP_URL` and `MAILPIT_URL` are all already set (e.g.
 * CI provides the services), nothing is started and those are used.
 */
export async function startServices(): Promise<RunningServices> {
  const databaseUrl = process.env["DATABASE_URL"] ?? "";
  const smtpUrl = process.env["SMTP_URL"] ?? "";
  const mailpitUrl = process.env["MAILPIT_URL"] ?? "";
  if (databaseUrl !== "" && smtpUrl !== "" && mailpitUrl !== "") {
    return {
      databaseUrl,
      smtpUrl,
      mailpitUrl,
      stop: () => Promise.resolve(),
    };
  }

  const compose = new DockerComposeEnvironment(
    composeRoot(process.cwd()),
    "compose.yaml",
  );
  // Names the containers after the factory run that started them, so it can
  // remove them if the test run is killed (the orchestrator's containers.ts).
  const run = process.env["FACTORY_RUN_ID"] ?? "";
  if (run !== "") {
    compose.withProjectName(`factory-${run}-${randomBytes(4).toString("hex")}`);
  }
  const environment = await compose
    .withEnvironment({
      POSTGRES_PORTS: "5432",
      MAILPIT_SMTP_PORTS: "1025",
      MAILPIT_HTTP_PORTS: "8025",
    })
    .withWaitStrategy("postgres-1", Wait.forHealthCheck())
    .withWaitStrategy("mailpit-1", Wait.forHealthCheck())
    .up(["postgres", "mailpit"]);

  const postgres = environment.getContainer("postgres-1");
  const mailpit = environment.getContainer("mailpit-1");
  const mailHost = mailpit.getHost();

  return {
    // Credentials match compose.yaml.
    databaseUrl: `postgres://app:app@${postgres.getHost()}:${String(postgres.getMappedPort(5432))}/app`,
    smtpUrl: `smtp://${mailHost}:${String(mailpit.getMappedPort(1025))}`,
    mailpitUrl: `http://${mailHost}:${String(mailpit.getMappedPort(8025))}`,
    stop: async () => {
      await environment.down();
    },
  };
}
