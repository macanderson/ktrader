/** Why a chart cannot be drawn: something about the data that the owner should know, said once. */
export class Missing extends Error {
  constructor(
    message: string,
    /** What is wrong is the request itself, and another one would work. */
    readonly isAsked = false
  ) {
    super(message)
  }
}
