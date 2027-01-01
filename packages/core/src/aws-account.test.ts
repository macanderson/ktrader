import { describe, expect, it } from "vitest"

import { accountsInName, hideArnAccounts } from "./aws-account"

describe("the AWS account in a text", () => {
  it("is hidden in every ARN, with and without a region, and the rest stays", () => {
    expect(
      hideArnAccounts(
        "arn:aws:sts::123456789012:assumed-role/bot/i-0 arn:aws-us-gov:sns:us-east-2:210987654321:alarms arn:aws:s3:::name/key",
        "[x]"
      )
    ).toBe(
      "arn:aws:sts::[x]:assumed-role/bot/i-0 arn:aws-us-gov:sns:us-east-2:[x]:alarms arn:aws:s3:::name/key"
    )
  })

  it("is read from a name that holds it, and from no longer number", () => {
    expect(accountsInName("made-up-documents-123456789012")).toEqual([
      "123456789012",
    ])
    expect(accountsInName("made-up-documents-1234567890123")).toEqual([])
    expect(accountsInName("my-bucket")).toEqual([])
  })
})
