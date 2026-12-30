/**
 * What no save may hold: keys in a text, and files that hold secrets by their name.
 * Nobody reads a file before scripts/progress.mjs uploads it, so this is the only guard.
 */

/** Files that hold secrets by their name, as a .gitignore. A save names them, and no more. */
export const SECRET_NAMES = `.env*
!.env.example
*.pem
*.key
*.p8
*.p12
*.pfx
.npmrc
.netrc
.pgpass
id_rsa
id_ed25519
credentials.json
`
/** New files that nobody misses: ktrader-data has no .gitignore of its own. */
export const JUNK = `node_modules/
.venv/
__pycache__/
.DS_Store
`

/** Letters of a key, with a digit and a letter among them: code has many names without. */
const VALUE = String.raw`(?=[^\s"']{0,200}\d)(?=[^\s"']{0,200}[A-Za-z])[\w+/=.~-]{20,}`
/** `process.env.X`, `secrets.X` and "a.name.with.dots" are no values, and a path is none. */
const NOT_A_VALUE = String.raw`(?![a-z]\w{0,40}\.\w)(?!\.{0,2}/)`
const NAME = String.raw`(?:SECRET|TOKEN|PASSWORD|PASSWD|(?:API|SECRET|PRIVATE|ACCESS|ENCRYPTION|SIGNING|MASTER|SERVICE|WEBHOOK)_KEY)`

/** Text that only a real key has. Every part has a limit, so that odd text costs no time. */
const KEY = new RegExp(
  [
    // To its last line, or as far as its letters go when the end is missing. A first line
    // with no letters of a key after it is made up, for a test or a check.
    String.raw`-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----(?:[\s\\nr"',+>|#]{0,40}(?:[\w-]{1,30}: [^\n]{0,200}\n){0,5})[\s\\nr"',+>|#]{0,40}[A-Za-z0-9+/=]{40}(?:[\s\S]{0,8000}?-----END [A-Z ]{0,30}PRIVATE KEY-----|[\w+/=\\\s]{0,8000})`,
    String.raw`\bgh[pousr]_[\w.-]{36,}`,
    String.raw`\bgithub_pat_\w{40,}`,
    String.raw`\bA[KS]IA[0-9A-Z]{16}\b`,
    String.raw`\bAIza[\w-]{35}`,
    String.raw`\b[rs]k_(?:live|test)_\w{20,}`,
    String.raw`\bwhsec_[\w+/=]{20,}`,
    String.raw`\bsk-(?:(?:ant|proj|svcacct|or-v1)-[\w-]{20,}|[A-Za-z0-9]{32,})`,
    String.raw`\bx(?:ox[abeoprs]|app)-[\w-]{20,}`,
    String.raw`\bhooks\.slack\.com/services/[\w/]{20,}`,
    String.raw`\bnpm_[A-Za-z0-9]{36}`,
    String.raw`\b(?:napi_[A-Za-z0-9]{30,}|npg_[A-Za-z0-9]{12,})`,
    String.raw`\bvercel_blob_rw_\w{20,}`,
    String.raw`\beyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20,}`,
    String.raw`\bBearer\s{1,3}${VALUE}`,
    // An address with a password in it. Not on this machine, and not on a made-up one.
    String.raw`\b(?:postgres(?:ql)?|rediss?|valkeys?|mysql|mongodb(?:\+srv)?|amqps?|https?):\/\/[^\s:@/"']{0,100}:(?![$<{*])[^\s@/"']{3,200}@(?![\w.-]{0,100}\b(?:example|test|invalid|local|localhost)\b)[\w-]{1,100}\.[\w.-]{1,200}`,
    // NAME_SECRET=..., NAME_SECRET: ..., "NAME_SECRET": "..."
    String.raw`\b[A-Z][A-Z0-9_]{0,60}?${NAME}["']?\s{0,3}[:=]\s{0,3}["']?${NOT_A_VALUE}${VALUE}`,
    String.raw`\b${NAME}["']?\s{0,3}[:=]\s{0,3}["']?${NOT_A_VALUE}${VALUE}`,
  ].join("|"),
  "g"
)

export const keysIn = (text) => new Set(text.match(KEY) ?? [])
/** `known` are keys that may stay. */
export const withoutKeys = (text, known = new Set()) =>
  text.replace(KEY, (key) => (known.has(key) ? key : "[a key was here]"))
