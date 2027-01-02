/** What the process takes of its machine, measured between two reports. */
export interface Load {
  messagesASecond: number
  cpu: number
  memoryMb: number
}

export class Meter {
  private ts: number
  private cpu = process.cpuUsage()
  private messages = 0

  constructor(now: number) {
    this.ts = now
  }

  read(messages: number, now: number): Load {
    const { user, system } = process.cpuUsage(this.cpu)
    const ms = Math.max(1, now - this.ts)
    const load = {
      messagesASecond: Math.round(((messages - this.messages) * 1_000) / ms),
      cpu: Number(((user + system) / 1_000 / ms).toFixed(3)),
      memoryMb: Math.round(process.memoryUsage.rss() / 1_048_576),
    }
    this.ts = now
    this.cpu = process.cpuUsage()
    this.messages = messages
    return load
  }
}
