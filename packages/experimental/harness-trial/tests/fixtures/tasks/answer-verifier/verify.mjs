/** Decides the world: the recorded replay must have made the child write the answer. */

import { readFileSync } from 'node:fs'

try {
  process.exit(readFileSync('answer.txt', 'utf8').trim() === 'hello from replay' ? 0 : 1)
} catch {
  process.exit(1)
}
