/**
 * Everything that differs between the two environments, and every name that a
 * person or another part of ktrader has to know. This repository is public: no
 * account number, address or secret belongs here.
 */

export const REGION = "us-east-2"

export const SERVICES = ["engine", "stream", "bot"] as const
export type ServiceName = (typeof SERVICES)[number]

export type EnvironmentName = "staging" | "production"

export interface ServiceSize {
  /** How many tasks run at all times. */
  count: number
  /** 1024 is one processor. */
  cpu: number
  memoryMiB: number
}

export interface EnvironmentSettings {
  name: EnvironmentName
  cidr: string
  zones: string[]
  natGateways: number
  /** Which deployments on Vercel may take the web role. */
  vercelEnvironment: "production" | "preview"
  valkey: { nodeType: string; nodes: number }
  /**
   * The version of the parameter that holds Valkey's password. CloudFormation
   * sees no change when only the parameter changes, so a new password needs a
   * new number here.
   */
  valkeyPasswordVersion: number
  services: Record<ServiceName, ServiceSize>
}

/** Who may exchange a token of another company for a role here. */
export const VERCEL = { team: "oxagen-inc", project: "ktrader" }

/**
 * The release job of the private repository, which adds the paid strategies to
 * the public images. GitHub puts the owner's and the repository's numbers into
 * the name, so a new repository with an old name is not let in.
 */
export const RELEASE_SUBJECT =
  "repo:macanderson@542881/ktrader-contracts@1515669170:environment:release"

/** Of the two engines one works and one waits. Every service needs at least two tasks. */
export const ENVIRONMENTS: EnvironmentSettings[] = [
  {
    name: "staging",
    cidr: "10.20.0.0/16",
    zones: ["us-east-2a", "us-east-2b"],
    natGateways: 1,
    vercelEnvironment: "preview",
    valkey: { nodeType: "cache.t4g.micro", nodes: 1 },
    valkeyPasswordVersion: 1,
    services: {
      engine: { count: 2, cpu: 512, memoryMiB: 1024 },
      stream: { count: 2, cpu: 256, memoryMiB: 512 },
      bot: { count: 2, cpu: 512, memoryMiB: 1024 },
    },
  },
  {
    name: "production",
    cidr: "10.30.0.0/16",
    zones: ["us-east-2a", "us-east-2b", "us-east-2c"],
    natGateways: 3,
    vercelEnvironment: "production",
    valkey: { nodeType: "cache.m7g.large", nodes: 2 },
    valkeyPasswordVersion: 1,
    services: {
      engine: { count: 2, cpu: 1024, memoryMiB: 2048 },
      stream: { count: 2, cpu: 1024, memoryMiB: 2048 },
      bot: { count: 2, cpu: 2048, memoryMiB: 4096 },
    },
  },
]

/**
 * The secrets of each service. Every name is a parameter at
 * /ktrader/<environment>/<service>/<name> and an environment variable of the
 * same name in the container. A task does not start while one is missing.
 */
export const SECRETS: Record<ServiceName, string[]> = {
  engine: ["DATABASE_URL", "KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY"],
  // Not a secret, but it is kept with the others: it checks the web app's tokens.
  stream: ["DATABASE_URL", "STREAM_TOKEN_PUBLIC_KEY"],
  // The last three are what today's bot reads. They go once it takes its prices
  // from the engine and keeps its books in Postgres.
  bot: [
    "DATABASE_URL",
    "BLOB_READ_WRITE_TOKEN",
    "KALSHI_API_KEY_ID",
    "KALSHI_PRIVATE_KEY",
  ],
}

/** Seconds between "stop" and the end. A bot cancels its waiting orders in this time. */
export const STOP_SECONDS: Record<ServiceName, number> = {
  engine: 30,
  stream: 30,
  // The most that Fargate allows.
  bot: 120,
}

/** The private package with the paid models. The engine and the bot load it by name. */
export const CONTRACT_PACKAGES = "@macanderson/ktrader-contracts"

export const STREAM_PORT = 8080
export const STREAM_HEALTH_PATH = "/healthz"
export const VALKEY_PORT = 6379
export const POSTGRES_PORT = 5432

/** What the web app has to name when it encrypts and the bot when it decrypts. */
export const KEY_CONTEXT = ["accountId", "connectionId"]

/** Parameters that belong to no single service. */
export const valkeyPasswordName = (environment: EnvironmentName) =>
  `/ktrader/${environment}/valkey/AUTH_TOKEN`
export const certificateName = (environment: EnvironmentName) =>
  `/ktrader/${environment}/stream/CERTIFICATE_ARN`
export const secretName = (
  environment: EnvironmentName,
  service: ServiceName,
  name: string
) => `/ktrader/${environment}/${service}/${name}`

export const repositoryName = (service: ServiceName) => `ktrader/${service}`
