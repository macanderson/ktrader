import {
  aws_ec2 as ec2,
  aws_iam as iam,
  aws_kms as kms,
  aws_logs as logs,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib"
import type { Construct } from "constructs"

import {
  type EnvironmentSettings,
  KEY_CONTEXT,
  POSTGRES_PORT,
  type ServiceName,
  STREAM_PORT,
  VALKEY_PORT,
  VERCEL,
} from "./settings"

interface FoundationProps extends StackProps {
  settings: EnvironmentSettings
  vercel: iam.IOidcProvider
}

/** Every way to get back what was encrypted. */
const DECRYPTING = ["kms:Decrypt", "kms:ReEncryptFrom"]

/** Enough to look after a key. Not to use it, and not to let somebody else use it through a grant. */
const LOOKING_AFTER = [
  "kms:CancelKeyDeletion",
  "kms:CreateAlias",
  "kms:DeleteAlias",
  "kms:DescribeKey",
  "kms:DisableKey",
  "kms:EnableKey",
  "kms:EnableKeyRotation",
  "kms:GetKeyPolicy",
  "kms:GetKeyRotationStatus",
  "kms:ListGrants",
  "kms:ListKeyPolicies",
  "kms:ListKeyRotations",
  "kms:ListResourceTags",
  "kms:PutKeyPolicy",
  "kms:RevokeGrant",
  "kms:ScheduleKeyDeletion",
  "kms:TagResource",
  "kms:UntagResource",
  "kms:UpdateAlias",
  "kms:UpdateKeyDescription",
]

/**
 * The part that stays: the network, who may talk to whom, and the keys. It is
 * deployed first, because the secrets are encrypted with a key from here.
 */
export class FoundationStack extends Stack {
  readonly network: ec2.Vpc
  readonly settingsKey: kms.Key
  readonly customerKey: kms.Key
  readonly botRole: iam.Role
  readonly loadBalancerGroup: ec2.SecurityGroup
  readonly valkeyGroup: ec2.SecurityGroup
  readonly serviceGroups: Record<ServiceName, ec2.SecurityGroup>

  constructor(scope: Construct, id: string, props: FoundationProps) {
    super(scope, id, props)
    const { settings } = props

    this.network = new ec2.Vpc(this, "Network", {
      ipAddresses: ec2.IpAddresses.cidr(settings.cidr),
      availabilityZones: settings.zones,
      natGateways: settings.natGateways,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        {
          name: "private",
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 20,
        },
        {
          name: "data",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
      // Nothing uses the default group. Emptying it would take a Lambda function.
      restrictDefaultSecurityGroup: false,
      flowLogs: {
        connections: {
          destination: ec2.FlowLogDestination.toCloudWatchLogs(
            new logs.LogGroup(this, "Connections", {
              logGroupName: `/ktrader/${settings.name}/connections`,
              retention: logs.RetentionDays.ONE_MONTH,
              removalPolicy: RemovalPolicy.DESTROY,
            })
          ),
        },
      },
    })

    // Who may talk to whom. Every rule of the environment is in this stack.
    const group = (name: string, description: string) =>
      new ec2.SecurityGroup(this, name, {
        vpc: this.network,
        description,
        allowAllOutbound: false,
      })
    this.loadBalancerGroup = group(
      "LoadBalancerGroup",
      "The only door from the internet. Leads to the stream"
    )
    this.valkeyGroup = group("ValkeyGroup", "Valkey. For the services only")
    const kmsGroup = group("KmsGroup", "The way to KMS. For the bot only")
    this.serviceGroups = {
      engine: group("EngineGroup", "The engine. Nothing connects to it"),
      stream: group("StreamGroup", "The stream. Behind the load balancer"),
      bot: group("BotGroup", "The bot. Nothing connects to it"),
    }

    this.loadBalancerGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(443),
      "Customers"
    )
    this.loadBalancerGroup.addEgressRule(
      this.serviceGroups.stream,
      ec2.Port.tcp(STREAM_PORT),
      "To the stream"
    )
    this.serviceGroups.stream.addIngressRule(
      this.loadBalancerGroup,
      ec2.Port.tcp(STREAM_PORT),
      "From the load balancer"
    )
    for (const service of Object.values(this.serviceGroups)) {
      service.addEgressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(443),
        "Kalshi, price sources and AWS"
      )
      service.addEgressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(POSTGRES_PORT),
        "Postgres at Neon"
      )
      service.addEgressRule(
        this.valkeyGroup,
        ec2.Port.tcp(VALKEY_PORT),
        "Valkey"
      )
      this.valkeyGroup.addIngressRule(
        service,
        ec2.Port.tcp(VALKEY_PORT),
        "From a service"
      )
    }
    kmsGroup.addIngressRule(
      this.serviceGroups.bot,
      ec2.Port.tcp(443),
      "From the bot"
    )

    // KMS inside the network, so that the key below can refuse every other way in.
    const kmsDoor = this.network.addInterfaceEndpoint("Kms", {
      service: ec2.InterfaceVpcEndpointAwsService.KMS,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [kmsGroup],
      open: false,
    })

    // The secrets of the services. Other servers in this account may read
    // parameters too, but without this key they get nothing readable.
    this.settingsKey = new kms.Key(this, "SettingsKey", {
      alias: `ktrader-${settings.name}-settings`,
      description: `The secrets of ktrader's services, ${settings.name}`,
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
    })

    this.botRole = new iam.Role(this, "BotRole", {
      roleName: `ktrader-${settings.name}-bot`,
      description:
        "The bot. The only one that can open a customer's Kalshi key",
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com", {
        conditions: {
          StringEquals: { "aws:SourceAccount": this.account },
        },
      }),
    })

    const issuer = `oidc.vercel.com/${VERCEL.team}`
    const webRole = new iam.Role(this, "WebRole", {
      roleName: `ktrader-${settings.name}-web`,
      description:
        "The web app on Vercel. Can lock a customer's Kalshi key and not open one",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(props.vercel.oidcProviderArn, {
        StringEquals: {
          [`${issuer}:aud`]: `https://vercel.com/${VERCEL.team}`,
          [`${issuer}:sub`]: `owner:${VERCEL.team}:project:${VERCEL.project}:environment:${settings.vercelEnvironment}`,
        },
      }),
    })

    // Both names have to be there and nothing else.
    const context = {
      "ForAllValues:StringEquals": { "kms:EncryptionContextKeys": KEY_CONTEXT },
      Null: Object.fromEntries(
        KEY_CONTEXT.map((key) => [`kms:EncryptionContext:${key}`, "false"])
      ),
    }

    // This policy alone decides. The usual sentence that lets an account's
    // own policies hand out the key is left out on purpose.
    this.customerKey = new kms.Key(this, "CustomerKey", {
      alias: `ktrader-${settings.name}-customers`,
      description: `Customers' Kalshi keys, ${settings.name}`,
      enableKeyRotation: true,
      pendingWindow: Duration.days(30),
      removalPolicy: RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            sid: "LookAfterTheKey",
            principals: [new iam.AccountRootPrincipal()],
            actions: LOOKING_AFTER,
            resources: ["*"],
          }),
          new iam.PolicyStatement({
            sid: "WebEncrypts",
            principals: [new iam.ArnPrincipal(webRole.roleArn)],
            actions: ["kms:Encrypt"],
            resources: ["*"],
            conditions: context,
          }),
          new iam.PolicyStatement({
            sid: "BotDecrypts",
            principals: [new iam.ArnPrincipal(this.botRole.roleArn)],
            actions: ["kms:Decrypt"],
            resources: ["*"],
            conditions: {
              ...context,
              StringEquals: { "aws:SourceVpce": kmsDoor.vpcEndpointId },
            },
          }),
          new iam.PolicyStatement({
            sid: "NobodyElseDecrypts",
            effect: iam.Effect.DENY,
            principals: [new iam.AnyPrincipal()],
            actions: DECRYPTING,
            resources: ["*"],
            conditions: {
              ArnNotEquals: { "aws:PrincipalArn": this.botRole.roleArn },
            },
          }),
        ],
      }),
    })

    new CfnOutput(this, "WebRoleArn", { value: webRole.roleArn })
    new CfnOutput(this, "CustomerKeyArn", { value: this.customerKey.keyArn })
  }
}
