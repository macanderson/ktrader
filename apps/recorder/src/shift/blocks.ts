/**
 * An hour of a busy stream is more text than a function has memory for, and more
 * than fits into one string. So the join keeps the lines where they are, in the
 * compressed parts, and works with their numbers. These are its tools: lists of
 * numbers that take little space, and a reader that unpacks a block of lines when
 * one of them is needed.
 */

/** Some lines of a shift that follow each other. */
export interface Block {
  /** How many lines it holds. */
  count: number
  /** Unpacks them. They are not kept, so ask as rarely as possible. */
  read(): readonly string[]
}

/** A list of numbers that only grows. It takes a fraction of the space of an array. */
export class Column {
  length = 0
  private values: Float64Array | Int32Array

  /** "whole" is for whole numbers below 2,147,483,648, "any" for every other. */
  constructor(private readonly kind: "whole" | "any") {
    this.values = this.make(16)
  }

  private make(size: number): Float64Array | Int32Array {
    return this.kind === "whole" ? new Int32Array(size) : new Float64Array(size)
  }

  push(value: number): void {
    if (this.length === this.values.length) {
      const larger = this.make(this.length * 2)
      larger.set(this.values)
      this.values = larger
    }
    this.values[this.length++] = value
  }

  /** The number at `i`. 0 beyond the end. */
  at(i: number): number {
    return i < this.length ? (this.values[i] ?? 0) : 0
  }

  /** Where the first number of at least `value` is, in a list that is in order. */
  firstFrom(value: number): number {
    let [low, high] = [0, this.length]
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.at(middle) < value) low = middle + 1
      else high = middle
    }
    return low
  }
}

/** The blocks that were used last, unpacked. Shared by all shifts of an hour. */
export class Unpacked {
  private readonly blocks = new Map<Block, readonly string[]>()

  constructor(private readonly most: number) {}

  linesOf(block: Block): readonly string[] {
    const lines = this.blocks.get(block) ?? block.read()
    // The one that was used last goes to the end.
    this.blocks.delete(block)
    this.blocks.set(block, lines)
    for (const oldest of this.blocks.keys()) {
      if (this.blocks.size <= this.most) break
      this.blocks.delete(oldest)
    }
    return lines
  }
}

/** The lines of one shift by number, out of its blocks. */
export class Texts {
  /** The number of the first line of every block, and of the line after the last. */
  readonly starts: readonly number[]
  private current = 0

  constructor(
    readonly blocks: readonly Block[],
    private readonly unpacked: Unpacked
  ) {
    const starts = [0]
    for (const { count } of blocks) starts.push((starts.at(-1) ?? 0) + count)
    this.starts = starts
  }

  at(line: number): string {
    const { starts } = this
    // Lines are mostly asked for in order: look at the same block first, then at the next ones.
    if (line < (starts[this.current] ?? 0)) this.current = 0
    while (line >= (starts[this.current + 1] ?? Infinity)) this.current += 1
    const block = this.blocks[this.current]
    const text =
      block && this.unpacked.linesOf(block)[line - (starts[this.current] ?? 0)]
    if (text === undefined) throw new Error(`There is no line ${line}.`)
    return text
  }
}
