/**
 * What no save may hold: keys in a text, and files that hold secrets by their name.
 * Nobody reads a file before scripts/progress.mjs uploads it, so this is the only guard.
 */

/** Names of files that no save holds, as a .gitignore: ktrader-data has none of its own. */
export const NEVER = `.env*
!.env.example
*.pem
*.key
*.p8
*.p12
.npmrc
.netrc
.pgpass
id_rsa
id_ed25519
credentials.json
node_modules/
.venv/
__pycache__/
.DS_Store
`

/**
 * Text that only a real key has. A private key counts to its last line, or as far as its
 * letters go when the end is missing. A setting like NAME_TOKEN=... counts only without
 * spaces and with a digit in it, because code has many names like that.
 */
const KEY = new RegExp(
  [
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----|[\w+/=\\\s]*)`,
    String.raw`\bgh[pousr]_\w{36}`,
    String.raw`\bgithub_pat_\w{40,}`,
    String.raw`\bA[KS]IA[0-9A-Z]{16}\b`,
    String.raw`\b[rs]k_(?:live|test)_\w{20,}`,
    String.raw`\bwhsec_[\w+/=]{20,}`,
    String.raw`\bsk-(?:ant|proj)-[\w-]{20,}`,
    String.raw`\bxox[abeoprs]-[\w-]{20,}`,
    String.raw`\b(?:napi_[A-Za-z0-9]{30,}|npg_[A-Za-z0-9]{12,})`,
    String.raw`\bvercel_blob_rw_\w{20,}`,
    String.raw`postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@[^\s/]+`,
    String.raw`\beyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20,}`,
    String.raw`\b[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z_]*=["']?(?=[^\s"']*\d)(?=[^\s"']*[A-Za-z])[\w+/=.-]{20,}`,
  ].join("|"),
  "g"
)

export const keysIn = (text) => new Set(text.match(KEY) ?? [])
/** `known` are keys that may stay. */
export const withoutKeys = (text, known = new Set()) =>
  text.replace(KEY, (key) => (known.has(key) ? key : "[a key was here]"))
