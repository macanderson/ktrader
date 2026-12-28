import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { App, type Stack } from "aws-cdk-lib"
import { Template } from "aws-cdk-lib/assertions"
import { beforeAll, describe, expect, it } from "vitest"

import { platform } from "../src/platform"
import { ENVIRONMENTS, REGION, SERVICES } from "../src/settings"

const HERE = import.meta.dirname
const ROOT = join(HERE, "..")

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Fields = { [key: string]: Json }
interface Resource {
  Type: string
  Properties: Fields
}
interface Statement {
  Sid?: string
  Effect: "Allow" | "Deny"
  Principal?: Json
  Action: string[]
  Resource: Json[]
  Condition?: { [operator: string]: Fields }
}

const list = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value]

/** Every resource of one kind, by its name in the template. */
function find(template: Fields, type: string): [string, Fields][] {
  const resources = template["Resources"] as unknown as Record<string, Resource>
  return Object.entries(resources)
    .filter(([, resource]) => resource.Type === type)
    .map(([name, resource]) => [name, resource.Properties])
}

function statementsOf(document: Json | undefined): Statement[] {
  const raw = (document as unknown as { Statement: Statement[] }).Statement
  return raw.map((statement) => ({
    ...statement,
    Action: list(statement.Action as string | string[]),
    Resource: list(statement.Resource as Json | Json[]),
  }))
}

/** Every permission that a role or a policy in this template gives. */
function permissions(template: Fields): Statement[] {
  const inline = find(template, "AWS::IAM::Role").flatMap(([, role]) =>
    list(role["Policies"] as Fields | Fields[] | undefined).flatMap((policy) =>
      statementsOf(policy["PolicyDocument"])
    )
  )
  const attached = [
    ...find(template, "AWS::IAM::Policy"),
    ...find(template, "AWS::IAM::ManagedPolicy"),
  ].flatMap(([, policy]) => statementsOf(policy["PolicyDocument"]))
  return [...inline, ...attached]
}

/** Whether "kms:De*" and the like would allow the action. */
function covers(pattern: string, action: string): boolean {
  const source = pattern
    .toLowerCase()
    .replaceAll(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".")
  return new RegExp(`^${source}$`).test(action.toLowerCase())
}
const allows = (statement: Statement, action: string) =>
  statement.Effect === "Allow" &&
  statement.Action.some((pattern) => covers(pattern, action))

const text = (value: Json | undefined) => JSON.stringify(value ?? null)
/** The order in a policy means nothing, and CDK sorts some lists and not others. */
const sorted = (value: Json | undefined) => list<Json>(value).map(text).sort()

let shared: Fields
let environments: {
  settings: (typeof ENVIRONMENTS)[number]
  foundation: Fields
  services: Fields
}[]
let stacks: Stack[]

beforeAll(() => {
  const { context } = JSON.parse(
    readFileSync(join(ROOT, "cdk.json"), "utf8")
  ) as { context: Record<string, unknown> }
  const built = platform(new App({ context }))
  const json = (stack: Stack) => Template.fromStack(stack).toJSON()
  shared = json(built.shared)
  environments = built.environments.map(
    ({ settings, foundation, services }) => ({
      settings,
      foundation: json(foundation),
      services: json(services),
    })
  )
  stacks = [
    built.shared,
    ...built.environments.flatMap((one) => [one.foundation, one.services]),
  ]
}, 60_000)

const templates = () => [
  shared,
  ...environments.flatMap((one) => [one.foundation, one.services]),
]

describe("the app", () => {
  it("has staging and production, all of it in us-east-2", () => {
    expect(environments.map((one) => one.settings.name)).toEqual([
      "staging",
      "production",
    ])
    expect(stacks.map((stack) => stack.region)).toEqual(
      stacks.map(() => REGION)
    )
    expect(REGION).toBe("us-east-2")
  })

  it("looks nothing up in an account and names no account", () => {
    expect(existsSync(join(ROOT, "cdk.context.json"))).toBe(false)
    const files = [
      ...readdirSync(join(ROOT, "src")).map((file) => join(ROOT, "src", file)),
      join(ROOT, "RUNBOOK.md"),
      join(ROOT, "README.md"),
      join(ROOT, "cdk.json"),
    ].map((file) => readFileSync(file, "utf8"))
    // CDK puts hashes into names, and a hash can have many digits in a row.
    for (const content of [...files, ...templates().map(text)]) {
      expect(content).not.toMatch(/(?<![0-9a-z])\d{12}(?![0-9a-z])/i)
    }
  })

  it("never switches real money on", () => {
    for (const template of templates()) {
      expect(text(template)).not.toContain("BOT_ALLOW_LIVE")
    }
  })
})

describe.each(
  ENVIRONMENTS.map((settings, at) => ({ name: settings.name, at }))
)("$name", ({ name, at }) => {
  const here = () => {
    const one = environments[at]
    if (!one) throw new Error(`No environment ${name}`)
    return one
  }
  const only = (template: Fields, type: string, part: string) => {
    const found = find(template, type).filter(([id]) => id.startsWith(part))
    expect(found, `${type} ${part}`).toHaveLength(1)
    return found[0] as [string, Fields]
  }

  /** The parts of the network of one kind, by their names in the foundation. */
  const subnets = (kind: "Public" | "Private" | "Isolated") => {
    const found = find(here().foundation, "AWS::EC2::Subnet")
      .filter(([, subnet]) =>
        (subnet["Tags"] as Fields[]).some(
          (tag) => tag["Key"] === "aws-cdk:subnet-type" && tag["Value"] === kind
        )
      )
      .map(([id]) => id)
    expect(found, kind).toHaveLength(here().settings.zones.length)
    return found
  }
  /** Checks that a list names exactly these parts of the foundation, once each. */
  const names = (value: Json | undefined, ids: string[]) => {
    const items = list<Json>(value).map(text)
    expect(items).toHaveLength(ids.length)
    for (const id of ids) {
      expect(items.filter((item) => item.includes(id))).toHaveLength(1)
    }
  }
  const securityGroup = (part: string) =>
    only(here().foundation, "AWS::EC2::SecurityGroup", part)[0]

  describe("the key for customers' Kalshi keys", () => {
    const key = () => only(here().foundation, "AWS::KMS::Key", "CustomerKey")
    const policy = () => statementsOf(key()[1]["KeyPolicy"])
    const role = (part: string) =>
      only(here().foundation, "AWS::IAM::Role", part)[0]

    it("lets the web app encrypt and nothing else", () => {
      const web = policy().filter((statement) =>
        text(statement.Principal).includes(role("WebRole"))
      )
      expect(web.map((statement) => statement.Action)).toEqual([
        ["kms:Encrypt"],
      ])
      expect(web[0]?.Effect).toBe("Allow")
    })

    it("lets only the web app encrypt and only the bot decrypt", () => {
      const holders = new Map([
        ["kms:Encrypt", "WebRole"],
        ["kms:Decrypt", "BotRole"],
      ])
      for (const action of [
        ...holders.keys(),
        "kms:ReEncryptFrom",
        "kms:ReEncryptTo",
        "kms:GenerateDataKey",
        "kms:CreateGrant",
      ]) {
        const who = policy().filter((statement) => allows(statement, action))
        const holder = holders.get(action)
        const expected = holder
          ? [{ AWS: { "Fn::GetAtt": [role(holder), "Arn"] } }]
          : []
        expect(
          who.map((statement) => statement.Principal),
          action
        ).toEqual(expected)
      }
    })

    it("refuses everybody else outright, whatever another policy says", () => {
      const refusals = policy().filter(
        (statement) => statement.Effect === "Deny"
      )
      expect(refusals).toHaveLength(1)
      expect(refusals[0]).toMatchObject({
        Principal: { AWS: "*" },
        Action: ["kms:Decrypt", "kms:ReEncryptFrom"],
        Resource: ["*"],
        Condition: {
          ArnNotEquals: {
            "aws:PrincipalArn": { "Fn::GetAtt": [role("BotRole"), "Arn"] },
          },
        },
      })
    })

    it("is named in no other policy", () => {
      // A role gets at this key through the key's own policy or not at all.
      const id = key()[0]
      for (const template of templates()) {
        for (const statement of permissions(template)) {
          const uses = statement.Action.some((action) =>
            /^(\*|kms:)/i.test(action)
          )
          if (!uses) continue
          expect(text(statement.Resource)).not.toContain(id)
          expect(statement.Resource).not.toContain("*")
        }
      }
    })

    it("needs the account and the connection as context, and nothing else", () => {
      for (const sid of ["WebEncrypts", "BotDecrypts"]) {
        const statement = policy().find((one) => one.Sid === sid)
        expect(statement?.Condition, sid).toMatchObject({
          "ForAllValues:StringEquals": {
            "kms:EncryptionContextKeys": ["accountId", "connectionId"],
          },
          Null: {
            "kms:EncryptionContext:accountId": "false",
            "kms:EncryptionContext:connectionId": "false",
          },
        })
      }
    })

    it("can only be decrypted with from inside the network", () => {
      const [door] = only(here().foundation, "AWS::EC2::VPCEndpoint", "")
      const bot = policy().find((one) => one.Sid === "BotDecrypts")
      expect(bot?.Condition).toMatchObject({
        StringEquals: { "aws:SourceVpce": { Ref: door } },
      })
    })

    it("outlives its stack", () => {
      const resources = here().foundation["Resources"] as Record<string, Fields>
      expect(resources[key()[0]]?.["DeletionPolicy"]).toBe("Retain")
    })
  })

  describe("the web app's role", () => {
    it("is for one Vercel project and one of its environments, by a short-lived token", () => {
      const [, role] = only(here().foundation, "AWS::IAM::Role", "WebRole")
      const trust = statementsOf(role["AssumeRolePolicyDocument"])
      expect(trust).toHaveLength(1)
      expect(trust[0]?.Action).toEqual(["sts:AssumeRoleWithWebIdentity"])
      const where = name === "production" ? "production" : "preview"
      expect(trust[0]?.Condition).toEqual({
        StringEquals: {
          "oidc.vercel.com/oxagen-inc:aud": "https://vercel.com/oxagen-inc",
          "oidc.vercel.com/oxagen-inc:sub": `owner:oxagen-inc:project:ktrader:environment:${where}`,
        },
      })
      expect(role["Policies"]).toBeUndefined()
      expect(role["ManagedPolicyArns"]).toBeUndefined()
    })

    it("comes with no long-lived key", () => {
      for (const template of templates()) {
        expect(find(template, "AWS::IAM::AccessKey")).toEqual([])
        expect(find(template, "AWS::IAM::User")).toEqual([])
      }
    })
  })

  describe("the way in from the internet", () => {
    it("is one load balancer, with HTTPS only", () => {
      const { foundation, services } = here()
      const open = [foundation, services].flatMap((template) => [
        ...find(template, "AWS::EC2::SecurityGroup").flatMap(([id, group]) =>
          list(
            group["SecurityGroupIngress"] as Fields | Fields[] | undefined
          ).map((rule) => ({ id, rule }))
        ),
        ...find(template, "AWS::EC2::SecurityGroupIngress").map(([, rule]) => ({
          id: text(rule["GroupId"]),
          rule,
        })),
      ])
      // A rule either names another group or is open to addresses.
      const toAddresses = open.filter(
        ({ rule }) => rule["SourceSecurityGroupId"] === undefined
      )
      expect(toAddresses).toHaveLength(1)
      expect(toAddresses[0]?.id).toMatch(/^LoadBalancerGroup/)
      expect(toAddresses[0]?.rule).toMatchObject({
        CidrIp: "0.0.0.0/0",
        FromPort: 443,
        ToPort: 443,
      })

      const doors = find(services, "AWS::ElasticLoadBalancingV2::LoadBalancer")
      expect(doors).toHaveLength(1)
      names(doors[0]?.[1]["SecurityGroups"], [
        securityGroup("LoadBalancerGroup"),
      ])
      names(doors[0]?.[1]["Subnets"], subnets("Public"))
      const listeners = find(services, "AWS::ElasticLoadBalancingV2::Listener")
      expect(listeners).toHaveLength(1)
      expect(listeners[0]?.[1]).toMatchObject({
        Port: 443,
        Protocol: "HTTPS",
        SslPolicy: "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09",
      })
    })

    it("leads to the stream and to no other service", () => {
      const { foundation, services } = here()
      const groups = ["EngineGroup", "BotGroup"].map(
        (part) => only(foundation, "AWS::EC2::SecurityGroup", part)[0]
      )
      for (const [, rule] of find(
        foundation,
        "AWS::EC2::SecurityGroupIngress"
      )) {
        for (const group of groups) {
          expect(text(rule["GroupId"])).not.toContain(group)
        }
      }
      for (const [, group] of find(foundation, "AWS::EC2::SecurityGroup")) {
        if (/engine|bot/i.test(text(group["GroupDescription"]))) {
          if (/Nothing connects/.test(text(group["GroupDescription"]))) {
            expect(group["SecurityGroupIngress"]).toBeUndefined()
          }
        }
      }
      const all = find(services, "AWS::ECS::Service")
      const groupOf = new Map([
        ["engine", "EngineGroup"],
        ["stream", "StreamGroup"],
        ["bot", "BotGroup"],
      ])
      expect(all).toHaveLength(SERVICES.length)
      for (const [, service] of all) {
        expect(service["NetworkConfiguration"]).toMatchObject({
          AwsvpcConfiguration: { AssignPublicIp: "DISABLED" },
        })
        const { AwsvpcConfiguration: place } = service[
          "NetworkConfiguration"
        ] as { AwsvpcConfiguration: Fields }
        const group = groupOf.get(service["ServiceName"] as string)
        names(place["SecurityGroups"], [securityGroup(group ?? "None")])
        names(place["Subnets"], subnets("Private"))
        const behind = list(service["LoadBalancers"] as Fields | Fields[])
        expect(behind.length).toBe(service["ServiceName"] === "stream" ? 1 : 0)
      }
      expect(find(services, "AWS::EC2::SecurityGroup")).toEqual([])
      expect(find(services, "AWS::EC2::SecurityGroupIngress")).toEqual([])
    })
  })

  describe("the services", () => {
    const task = (service: string) => {
      const [, found] = only(
        here().services,
        "AWS::ECS::TaskDefinition",
        `${service}task`
      )
      const containers = found["ContainerDefinitions"] as Fields[]
      expect(containers).toHaveLength(1)
      return { task: found, container: containers[0] as Fields }
    }

    it("run two engines, and at least two streams and two bots", () => {
      const counts = new Map(
        find(here().services, "AWS::ECS::Service").map(([, service]) => [
          service["ServiceName"],
          service["DesiredCount"],
        ])
      )
      expect(counts.get("engine")).toBe(2)
      expect(counts.get("stream")).toBeGreaterThanOrEqual(2)
      expect(counts.get("bot")).toBeGreaterThanOrEqual(2)
    })

    it.each(SERVICES)("run the %s on ARM, locked down", (service) => {
      const { task: definition, container } = task(service)
      expect(definition).toMatchObject({
        RequiresCompatibilities: ["FARGATE"],
        RuntimePlatform: { CpuArchitecture: "ARM64" },
      })
      expect(container).toMatchObject({
        ReadonlyRootFilesystem: true,
        LinuxParameters: { Capabilities: { Drop: ["ALL"] } },
      })
    })

    it.each(SERVICES)("name the %s's image by its hash", (service) => {
      const image = text(task(service).container["Image"])
      expect(image).toContain(`/ktrader/${service}@`)
      expect(image).toContain(`{"Ref":"${service}Digest"}`)
      const parameters = here().services["Parameters"] as Record<string, Fields>
      const hash = parameters[`${service}Digest`]
      expect(hash?.["AllowedPattern"]).toBe("sha256:[0-9a-f]{64}")
      expect(hash?.["Default"]).toBeUndefined()
    })

    it("give a stopping bot 120 seconds", () => {
      expect(task("bot").container["StopTimeout"]).toBe(120)
    })

    it.each(SERVICES)("give the %s only its own secrets", (service) => {
      const allowed = [
        `parameter/ktrader/${name}/${service}/`,
        `parameter/ktrader/${name}/valkey/`,
      ]
      const [, starter] = only(
        here().services,
        "AWS::IAM::Role",
        `${service}starter`
      )
      const secrets = task(service).container["Secrets"] as Fields[]
      const parameters = secrets.map((secret) => secret["ValueFrom"] ?? null)
      expect(parameters.length).toBeGreaterThan(0)
      for (const parameter of parameters) {
        expect(allowed.some((path) => text(parameter).includes(path))).toBe(
          true
        )
      }

      // Everything that the role may do, and not only the part about secrets.
      expect(starter["ManagedPolicyArns"]).toBeUndefined()
      expect(find(here().services, "AWS::IAM::Policy")).toEqual([])
      expect(find(here().services, "AWS::IAM::ManagedPolicy")).toEqual([])
      const policies = starter["Policies"] as Fields[]
      expect(policies).toHaveLength(1)
      const statements = statementsOf(policies[0]?.["PolicyDocument"])
      expect(statements).toHaveLength(5)
      const may = (...actions: string[]) => {
        const found = statements.filter(
          (statement) =>
            text(sorted(statement.Action)) === text(sorted(actions))
        )
        expect(found, actions.join()).toHaveLength(1)
        expect(found[0]?.Effect).toBe("Allow")
        return found[0] as Statement
      }
      const signIn = may("ecr:GetAuthorizationToken")
      expect(signIn.Resource).toEqual(["*"])
      const pull = may(
        "ecr:BatchCheckLayerAvailability",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer"
      )
      expect(pull.Resource).toHaveLength(1)
      expect(text(pull.Resource)).toContain(`:repository/ktrader/${service}"`)
      const write = may("logs:CreateLogStream", "logs:PutLogEvents")
      const [log] = only(
        here().services,
        "AWS::Logs::LogGroup",
        `${service}log`
      )
      expect(write.Resource).toEqual([{ "Fn::GetAtt": [log, "Arn"] }])
      const read = may("ssm:GetParameters")
      expect(sorted(read.Resource)).toEqual(sorted(parameters))
      const open = may("kms:Decrypt")
      const [settingsKey] = only(
        here().foundation,
        "AWS::KMS::Key",
        "SettingsKey"
      )
      names(open.Resource, [settingsKey])
      expect(Object.keys(open.Condition ?? {})).toEqual(["StringEquals"])
      const when: Fields = open.Condition?.["StringEquals"] ?? {}
      const { "kms:EncryptionContext:PARAMETER_ARN": context, ...others } = when
      expect(others).toEqual({
        "kms:ViaService": `ssm.${REGION}.amazonaws.com`,
      })
      expect(sorted(context)).toEqual(sorted(parameters))

      // A secret must never sit in the template as a plain setting.
      const plain = task(service).container["Environment"] as Fields[]
      for (const setting of plain) {
        expect(setting["Name"]).not.toMatch(/TOKEN|SECRET|PRIVATE|DATABASE/)
      }
    })

    it("give no running container a permission in a policy", () => {
      const { foundation, services } = here()
      const running = [
        only(foundation, "AWS::IAM::Role", "BotRole"),
        only(services, "AWS::IAM::Role", "enginerole"),
        only(services, "AWS::IAM::Role", "streamrole"),
      ]
      for (const [id, role] of running) {
        expect(role["Policies"]).toBeUndefined()
        expect(role["ManagedPolicyArns"]).toBeUndefined()
        for (const template of [foundation, services]) {
          for (const [, policy] of find(template, "AWS::IAM::Policy")) {
            expect(text(policy["Roles"])).not.toContain(id)
          }
        }
      }
    })
  })

  it("keeps every log for 30 days", () => {
    const groups = [here().foundation, here().services].flatMap((template) =>
      find(template, "AWS::Logs::LogGroup")
    )
    expect(groups).toHaveLength(SERVICES.length + 1)
    for (const [id, group] of groups) {
      expect(group["RetentionInDays"], id).toBe(30)
    }
  })

  it("keeps Valkey inside the network and behind a password", () => {
    const { foundation, services } = here()
    const [, valkey] = only(
      services,
      "AWS::ElastiCache::ReplicationGroup",
      "Valkey"
    )
    expect(valkey).toMatchObject({
      Engine: "valkey",
      TransitEncryptionEnabled: true,
      AtRestEncryptionEnabled: true,
      AuthToken: `{{resolve:ssm-secure:/ktrader/${name}/valkey/AUTH_TOKEN:1}}`,
    })
    const group = securityGroup("ValkeyGroup")
    names(valkey["SecurityGroupIds"], [group])
    const [place, where] = only(
      services,
      "AWS::ElastiCache::SubnetGroup",
      "ValkeySubnets"
    )
    expect(valkey["CacheSubnetGroupName"]).toEqual({ Ref: place })
    names(where["SubnetIds"], subnets("Isolated"))
    const rules = find(foundation, "AWS::EC2::SecurityGroupIngress").filter(
      ([, rule]) => text(rule["GroupId"]).includes(group)
    )
    expect(rules).toHaveLength(SERVICES.length)
    for (const [, rule] of rules) {
      expect(rule).toMatchObject({ FromPort: 6379, ToPort: 6379 })
      expect(rule["SourceSecurityGroupId"]).toBeDefined()
    }
  })
})

describe("the release job", () => {
  it("may add images for one repository's release and do nothing else", () => {
    const roles = find(shared, "AWS::IAM::Role")
    expect(roles).toHaveLength(1)
    const trust = statementsOf(roles[0]?.[1]["AssumeRolePolicyDocument"])
    expect(trust[0]?.Condition).toEqual({
      StringEquals: {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": expect.stringMatching(
          /^repo:[^*]+\/ktrader-contracts@\d+:environment:release$/
        ) as string,
      },
    })
    for (const statement of permissions(shared)) {
      for (const action of statement.Action) expect(action).toMatch(/^ecr:/)
      for (const action of ["ecr:BatchDeleteImage", "ecr:DeleteRepository"]) {
        expect(allows(statement, action)).toBe(false)
      }
    }
  })

  it("cannot change an image that has a name", () => {
    const stores = find(shared, "AWS::ECR::Repository")
    expect(stores.map(([, store]) => store["RepositoryName"])).toEqual(
      SERVICES.map((service) => `ktrader/${service}`)
    )
    for (const [, store] of stores) {
      expect(store["ImageTagMutability"]).toBe("IMMUTABLE")
    }
  })
})
