/**
 * The number of an AWS account in a text. Nobody outside may read it, and an error of AWS can
 * quote it without the bucket's name: "User: arn:aws:sts::<number>:assumed-role/... is not
 * authorized". The log filters of the bot and of the web app share these two ways to find it.
 */

/** The account field of an ARN, so that another account than our own is hidden too. */
const IN_AN_ARN = /(\barn:aws[a-z-]*:[\w-]*:[\w-]*:)\d{12}(?!\d)/g

/** The text with `mark` in place of the account in every ARN. */
export const hideArnAccounts = (text: string, mark: string): string =>
  text.replace(IN_AN_ARN, `$1${mark}`)

/**
 * The account numbers inside a name such as that of the documents bucket. Hidden by value, they are
 * also found where no ARN is: in the address of a queue or of a container registry.
 */
export const accountsInName = (name: string): string[] =>
  name.match(/(?<!\d)\d{12}(?!\d)/g) ?? []
