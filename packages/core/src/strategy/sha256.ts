/**
 * SHA-256, written out here because this package uses nothing that only one
 * runtime has. A hash that names a strategy has to be the same in the browser, on
 * the server and in the bot, and it has to be there at once.
 *
 * Source: FIPS 180-4. The tests hold its published examples.
 */

type State = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

const START: State = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
]

const ROUNDS: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

const BLOCK_BYTES = 64

/** The SHA-256 of a text in UTF-8, as 64 hexadecimal digits. */
export function sha256(text: string): string {
  const message = padded(utf8(text))
  let state = START
  for (let at = 0; at < message.byteLength; at += BLOCK_BYTES)
    state = compress(state, schedule(message, at))
  return state
    .map((word) => (word >>> 0).toString(16).padStart(8, "0"))
    .join("")
}

function utf8(text: string): number[] {
  const bytes: number[] = []
  const rest = (code: number, shift: number): number =>
    0x80 | ((code >> shift) & 0x3f)
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0
    // Half of a pair is no character. Every encoder writes the same sign for it.
    const code = point >= 0xd800 && point <= 0xdfff ? 0xfffd : point
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), rest(code, 0))
    else if (code < 0x10000)
      bytes.push(0xe0 | (code >> 12), rest(code, 6), rest(code, 0))
    else
      bytes.push(
        0xf0 | (code >> 18),
        rest(code, 12),
        rest(code, 6),
        rest(code, 0)
      )
  }
  return bytes
}

/** The message, a one, zeros and its length in bits, in whole blocks. */
function padded(bytes: readonly number[]): DataView {
  const size = Math.ceil((bytes.length + 9) / BLOCK_BYTES) * BLOCK_BYTES
  const view = new DataView(new ArrayBuffer(size))
  bytes.forEach((byte, i) => {
    view.setUint8(i, byte)
  })
  view.setUint8(bytes.length, 0x80)
  const bits = bytes.length * 8
  view.setUint32(size - 8, Math.floor(bits / 4_294_967_296))
  view.setUint32(size - 4, bits)
  return view
}

const turn = (word: number, by: number): number =>
  (word >>> by) | (word << (32 - by))

/** The 64 words that one block of the message is stretched to. */
function schedule(message: DataView, at: number): DataView {
  const words = new DataView(new ArrayBuffer(ROUNDS.length * 4))
  const word = (i: number): number => words.getUint32(i * 4)
  for (let i = 0; i < ROUNDS.length; i++) {
    if (i < 16) {
      words.setUint32(i * 4, message.getUint32(at + i * 4))
      continue
    }
    const early = word(i - 15)
    const late = word(i - 2)
    const mixedEarly = turn(early, 7) ^ turn(early, 18) ^ (early >>> 3)
    const mixedLate = turn(late, 17) ^ turn(late, 19) ^ (late >>> 10)
    // Whatever goes above 32 bits is dropped when it is written.
    words.setUint32(i * 4, word(i - 16) + mixedEarly + word(i - 7) + mixedLate)
  }
  return words
}

function compress(before: State, words: DataView): State {
  let [a, b, c, d, e, f, g, h] = before
  ROUNDS.forEach((round, i) => {
    const mixedE = turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)
    const chosen = (e & f) ^ (~e & g)
    const first = (h + mixedE + chosen + round + words.getUint32(i * 4)) | 0
    const mixedA = turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)
    const majority = (a & b) ^ (a & c) ^ (b & c)
    h = g
    g = f
    f = e
    e = (d + first) | 0
    d = c
    c = b
    b = a
    a = (first + mixedA + majority) | 0
  })
  return [
    (before[0] + a) | 0,
    (before[1] + b) | 0,
    (before[2] + c) | 0,
    (before[3] + d) | 0,
    (before[4] + e) | 0,
    (before[5] + f) | 0,
    (before[6] + g) | 0,
    (before[7] + h) | 0,
  ]
}
