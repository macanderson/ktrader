/** The most that an address may have, by the rules of mail. */
const LONGEST = 254
const EMAIL =
  /^[^\s@<>",;:\\()[\]]+@[^\s@<>",;:\\()[\]]+\.[^\s@<>",;:\\()[\].]{2,}$/

/** Whether this can be an address at all. Whether somebody reads it only a mail can tell. */
export const isEmail = (text: string): boolean =>
  text.length <= LONGEST && EMAIL.test(text)
