/** Decides the world: the child must have written `effect.txt` with `pass`. */

import { readFileSync } from 'node:fs'

try {
  process.exit(readFileSync('effect.txt', 'utf8') === 'pass' ? 0 : 1)
} catch {
  process.exit(1)
}
