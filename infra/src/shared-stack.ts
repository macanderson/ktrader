import {
  aws_ecr as ecr,
  aws_iam as iam,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib"
import type { Construct } from "constructs"

import { RELEASE_SUBJECT, repositoryName, SERVICES, VERCEL } from "./settings"

const GITHUB = "token.actions.githubusercontent.com"

/**
 * What both environments share: the image store, so that production runs the
 * same bytes that were tried on staging, and the two companies whose short-lived
 * tokens this account accepts. An account can hold each of those only once.
 */
export class SharedStack extends Stack {
  readonly vercel: iam.IOidcProvider

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props)

    const images = SERVICES.map(
      (service) =>
        new ecr.Repository(this, `Images-${service}`, {
          repositoryName: repositoryName(service),
          imageTagMutability: ecr.TagMutability.IMMUTABLE,
          imageScanOnPush: true,
          removalPolicy: RemovalPolicy.RETAIN,
          // Tagged images stay: one of them may be what production runs.
          lifecycleRules: [
            {
              tagStatus: ecr.TagStatus.UNTAGGED,
              maxImageAge: Duration.days(14),
            },
          ],
        })
    )

    this.vercel = new iam.OidcProviderNative(this, "Vercel", {
      url: `https://oidc.vercel.com/${VERCEL.team}`,
      clientIds: [`https://vercel.com/${VERCEL.team}`],
    })

    const github = new iam.OidcProviderNative(this, "GitHub", {
      url: `https://${GITHUB}`,
      clientIds: ["sts.amazonaws.com"],
    })

    // It can add images. It cannot delete one or start anything.
    const release = new iam.Role(this, "Release", {
      roleName: "ktrader-release",
      description: "The release job on GitHub. Adds images and nothing else",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(github.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB}:aud`]: "sts.amazonaws.com",
          [`${GITHUB}:sub`]: RELEASE_SUBJECT,
        },
      }),
    })
    for (const repository of images) repository.grantPullPush(release)

    new CfnOutput(this, "ReleaseRoleArn", { value: release.roleArn })
  }
}
