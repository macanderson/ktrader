/**
 * Finds any of the words in a headline, whatever their case. Words are separated
 * by "|". A star stands for any ending: "halt*" also finds "halted".
 */
export function words(list: string): RegExp {
  const patterns = list
    .split("|")
    .map((word) => word.trim().replace(/[.$]/g, "\\$&").replaceAll("*", "\\w*"))
  return new RegExp(`(?<!\\w)(?:${patterns.join("|")})(?!\\w)`, "i")
}
