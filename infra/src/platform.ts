import { type App, Tags } from "aws-cdk-lib"

import { FoundationStack } from "./foundation-stack"
import { ServicesStack } from "./services-stack"
import { ENVIRONMENTS, REGION } from "./settings"
import { SharedStack } from "./shared-stack"

/**
 * All stacks. The account is whichever one the person who deploys is signed in
 * to, so its number is never written down here.
 */
export function platform(app: App) {
  const env = { region: REGION }
  const shared = new SharedStack(app, "ktrader-shared", {
    env,
    description:
      "ktrader: the image store and the sign-in for Vercel and GitHub",
    terminationProtection: true,
  })

  const environments = ENVIRONMENTS.map((settings) => {
    const production = settings.name === "production"
    const foundation = new FoundationStack(
      app,
      `ktrader-${settings.name}-foundation`,
      {
        env,
        settings,
        vercel: shared.vercel,
        description: `ktrader ${settings.name}: the network, the keys and the web app's role`,
        terminationProtection: true,
      }
    )
    const services = new ServicesStack(
      app,
      `ktrader-${settings.name}-services`,
      {
        env,
        settings,
        foundation,
        description: `ktrader ${settings.name}: engine, stream, bot and Valkey`,
        terminationProtection: production,
      }
    )
    // The images have to exist before a service can start.
    services.addStackDependency(shared)
    Tags.of(foundation).add("environment", settings.name)
    Tags.of(services).add("environment", settings.name)
    return { settings, foundation, services }
  })
  Tags.of(app).add("project", "ktrader")

  return { shared, environments }
}
