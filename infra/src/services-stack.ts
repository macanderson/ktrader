import {
  aws_certificatemanager as acm,
  aws_ec2 as ec2,
  aws_ecr as ecr,
  aws_ecs as ecs,
  aws_elasticache as elasticache,
  aws_elasticloadbalancingv2 as elb,
  aws_iam as iam,
  aws_logs as logs,
  aws_ssm as ssm,
  CfnOutput,
  CfnParameter,
  Duration,
  RemovalPolicy,
  SecretValue,
  Size,
  Stack,
  type StackProps,
} from "aws-cdk-lib"
import type { Construct } from "constructs"

import type { FoundationStack } from "./foundation-stack"
import {
  certificateName,
  CONTRACT_PACKAGES,
  type EnvironmentSettings,
  repositoryName,
  secretName,
  SECRETS,
  type ServiceName,
  STOP_SECONDS,
  STREAM_HEALTH_PATH,
  STREAM_PORT,
  VALKEY_PORT,
  valkeyPasswordName,
} from "./settings"

interface ServicesProps extends StackProps {
  settings: EnvironmentSettings
  foundation: FoundationStack
}

/** What runs: Valkey, the three services and the way in from the internet. */
export class ServicesStack extends Stack {
  private readonly settings: EnvironmentSettings
  private readonly foundation: FoundationStack
  private readonly cluster: ecs.Cluster
  private readonly valkeyHost: string

  constructor(scope: Construct, id: string, props: ServicesProps) {
    super(scope, id, props)
    this.settings = props.settings
    this.foundation = props.foundation

    this.valkeyHost = this.valkey()
    this.cluster = new ecs.Cluster(this, "Cluster", {
      clusterName: `ktrader-${this.settings.name}`,
      vpc: this.foundation.network,
    })

    // Neither of these two gets anything from AWS beyond its start.
    this.service("engine", this.emptyRole("engine"))
    const stream = this.service("stream", this.emptyRole("stream"))
    this.service("bot", this.foundation.botRole)

    this.wayIn(stream)
  }

  /** Live messages only. What they carry is in Postgres first, so it may be lost. */
  private valkey(): string {
    const { network, valkeyGroup } = this.foundation
    const { valkey, name, valkeyPasswordVersion } = this.settings
    const spare = valkey.nodes > 1

    const subnets = new elasticache.CfnSubnetGroup(this, "ValkeySubnets", {
      description: "The part of the network without a way out",
      subnetIds: network.selectSubnets({
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      }).subnetIds,
    })
    const parameters = new elasticache.CfnParameterGroup(
      this,
      "ValkeyParameters",
      {
        cacheParameterGroupFamily: "valkey9",
        description: "Says so when it is full, and never drops a lease quietly",
        properties: { "maxmemory-policy": "noeviction" },
      }
    )
    const group = new elasticache.CfnReplicationGroup(this, "Valkey", {
      replicationGroupDescription: `ktrader ${name}: live messages`,
      engine: "valkey",
      engineVersion: "9.2",
      cacheNodeType: valkey.nodeType,
      numCacheClusters: valkey.nodes,
      automaticFailoverEnabled: spare,
      multiAzEnabled: spare,
      port: VALKEY_PORT,
      cacheSubnetGroupName: subnets.ref,
      cacheParameterGroupName: parameters.ref,
      securityGroupIds: [valkeyGroup.securityGroupId],
      atRestEncryptionEnabled: true,
      transitEncryptionEnabled: true,
      authToken: SecretValue.ssmSecure(
        valkeyPasswordName(name),
        String(valkeyPasswordVersion)
      ).unsafeUnwrap(),
      snapshotRetentionLimit: 0,
    })
    return group.attrPrimaryEndPointAddress
  }

  private emptyRole(service: ServiceName): iam.Role {
    return new iam.Role(this, `${service}-role`, {
      roleName: `ktrader-${this.settings.name}-${service}`,
      description: `The ${service}. May do nothing in AWS`,
      assumedBy: this.tasks(),
    })
  }

  private tasks() {
    return new iam.ServicePrincipal("ecs-tasks.amazonaws.com", {
      conditions: { StringEquals: { "aws:SourceAccount": this.account } },
    })
  }

  private service(service: ServiceName, role: iam.Role): ecs.FargateService {
    const { name, services } = this.settings
    const { settingsKey, serviceGroups } = this.foundation
    const size = services[service]

    // No default: whoever deploys has to say which bytes run. A later
    // deployment that leaves it out keeps the bytes of the last one.
    const hash = new CfnParameter(this, `${service}Digest`, {
      description: `The hash of the ${service}'s image, as sha256:...`,
      allowedPattern: "sha256:[0-9a-f]{64}",
      constraintDescription: "sha256: and 64 characters from 0-9 and a-f",
    })
    const images = ecr.Repository.fromRepositoryName(
      this,
      `${service}-images`,
      repositoryName(service)
    )
    const log = new logs.LogGroup(this, `${service}-log`, {
      logGroupName: `/ktrader/${name}/${service}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    })
    const secrets = [
      ...SECRETS[service].map((secret) => ({
        variable: secret,
        path: secretName(name, service, secret),
      })),
      { variable: "VALKEY_AUTH_TOKEN", path: valkeyPasswordName(name) },
    ].map(({ variable, path }) => ({
      variable,
      parameter: ssm.StringParameter.fromSecureStringParameterAttributes(
        this,
        `${service}-${variable}`,
        { parameterName: path }
      ),
    }))
    const parameterArns = secrets.map(({ parameter }) => parameter.parameterArn)

    // What starts a task, before any of our code runs. The container never has this role.
    // AWS documents the condition on the account for a task's own role and not for this one.
    const starter = new iam.Role(this, `${service}-starter`, {
      roleName: `ktrader-${name}-${service}-start`,
      description: `Fetches the ${service}'s image and secrets, and opens its log`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      inlinePolicies: {
        start: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: ["ecr:GetAuthorizationToken"],
              resources: ["*"],
            }),
            new iam.PolicyStatement({
              actions: [
                "ecr:BatchCheckLayerAvailability",
                "ecr:BatchGetImage",
                "ecr:GetDownloadUrlForLayer",
              ],
              resources: [images.repositoryArn],
            }),
            new iam.PolicyStatement({
              actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
              resources: [log.logGroupArn],
            }),
            new iam.PolicyStatement({
              actions: ["ssm:GetParameters"],
              resources: parameterArns,
            }),
            new iam.PolicyStatement({
              actions: ["kms:Decrypt"],
              resources: [settingsKey.keyArn],
              conditions: {
                StringEquals: {
                  "kms:ViaService": `ssm.${this.region}.amazonaws.com`,
                  "kms:EncryptionContext:PARAMETER_ARN": parameterArns,
                },
              },
            }),
          ],
        }),
      },
    })

    const task = new ecs.FargateTaskDefinition(this, `${service}-task`, {
      family: `ktrader-${name}-${service}`,
      cpu: size.cpu,
      memoryLimitMiB: size.memoryMiB,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      // The policy above is complete, so the library must not widen it.
      executionRole: starter.withoutPolicyUpdates(),
      taskRole: role.withoutPolicyUpdates(),
    })
    const linux = new ecs.LinuxParameters(this, `${service}-linux`, {
      initProcessEnabled: true,
    })
    linux.dropCapabilities(ecs.Capability.ALL)
    // The disk is read-only. TypeScript is compiled into this small piece of memory at the start.
    linux.addTmpfs({ containerPath: "/tmp", size: 64 })

    task.addContainer(service, {
      containerName: service,
      image: ecs.ContainerImage.fromRegistry(
        `${images.repositoryUri}@${hash.valueAsString}`
      ),
      environment: {
        KTRADER_ENVIRONMENT: name,
        // Without the password, which comes as a secret beside it.
        VALKEY_URL: `rediss://${this.valkeyHost}:${VALKEY_PORT}`,
        ...(service === "stream"
          ? { STREAM_PORT: String(STREAM_PORT) }
          : { CONTRACT_PACKAGES }),
        ...(service === "bot"
          ? { VAULT_KMS_KEY_ID: this.foundation.customerKey.keyArn }
          : {}),
      },
      secrets: Object.fromEntries(
        secrets.map(({ variable, parameter }) => [
          variable,
          ecs.Secret.fromSsmParameter(parameter),
        ])
      ),
      portMappings:
        service === "stream" ? [{ containerPort: STREAM_PORT }] : [],
      readonlyRootFilesystem: true,
      linuxParameters: linux,
      stopTimeout: Duration.seconds(STOP_SECONDS[service]),
      // A full log must never hold up an order.
      logging: ecs.LogDrivers.awsLogs({
        logGroup: log,
        streamPrefix: service,
        mode: ecs.AwsLogDriverMode.NON_BLOCKING,
        maxBufferSize: Size.mebibytes(8),
      }),
    })

    return new ecs.FargateService(this, `${service}-service`, {
      serviceName: service,
      cluster: this.cluster,
      taskDefinition: task,
      desiredCount: size.count,
      assignPublicIp: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      // All rules are in the foundation. "mutable: false" keeps them there.
      securityGroups: [this.fixed(service, serviceGroups[service])],
      // New tasks first, then the old ones stop. A version that does not come up is taken back.
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: true },
      availabilityZoneRebalancing: ecs.AvailabilityZoneRebalancing.ENABLED,
      ...(service === "stream"
        ? { healthCheckGracePeriod: Duration.seconds(60) }
        : {}),
    })
  }

  private fixed(id: string, group: ec2.SecurityGroup): ec2.ISecurityGroup {
    return ec2.SecurityGroup.fromSecurityGroupId(
      this,
      `${id}-group`,
      group.securityGroupId,
      { mutable: false }
    )
  }

  /** HTTPS from the internet to the stream. There is no plain HTTP, not even to redirect. */
  private wayIn(stream: ecs.FargateService): void {
    const { network, loadBalancerGroup } = this.foundation
    const production = this.settings.name === "production"

    const balancer = new elb.ApplicationLoadBalancer(this, "LoadBalancer", {
      vpc: network,
      internetFacing: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroup: this.fixed("load-balancer", loadBalancerGroup),
      deletionProtection: production,
      dropInvalidHeaderFields: true,
      // Longer than the pause between two signs of life on a quiet stream.
      idleTimeout: Duration.seconds(120),
    })
    const listener = balancer.addListener("Https", {
      port: 443,
      protocol: elb.ApplicationProtocol.HTTPS,
      open: false,
      sslPolicy: elb.SslPolicy.TLS13_12_RES_PQ,
      certificates: [
        acm.Certificate.fromCertificateArn(
          this,
          "Certificate",
          ssm.StringParameter.valueForStringParameter(
            this,
            certificateName(this.settings.name)
          )
        ),
      ],
    })
    listener.addTargets("Stream", {
      port: STREAM_PORT,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [stream],
      healthCheck: {
        path: STREAM_HEALTH_PATH,
        interval: Duration.seconds(10),
        timeout: Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
      // Open streams last for hours. The task itself says goodbye to them when it stops.
      deregistrationDelay: Duration.seconds(15),
    })

    new CfnOutput(this, "StreamAddress", {
      value: balancer.loadBalancerDnsName,
    })
  }
}
