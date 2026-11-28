/**
 * Experimental harness trial: materialises a candidate composition overlay,
 * executes it against a task suite in isolated child processes, and decides each
 * task in the world. Provides `ctx.harnessTrial`; the model-facing tool ships in
 * the separate `./tools` function plugin so mounting both cannot mount the
 * service twice.
 * @module @deepseek-ai/dsh-harness-trial
 */

export type * from './types.ts'
export { HarnessTrialService, Config, SERVICE_KEY } from './service.ts'
export { HarnessTrialService as default } from './service.ts'
export {
  FROZEN_ROW_IDS,
  REQUIRED_FROZEN_ROW_IDS,
  assertFrozenRowsResolved,
  emitRevisionYaml,
  materializeRevision,
  mergeConfig,
} from './overlay.ts'
export { emitTransportYaml, trialArgv } from './transport.ts'
export { parseSessionId, parseUsage } from './ndjson.ts'
export { runChild, verifyTask } from './child.ts'
export { harnessTrialDomain } from './spec.ts'
export { appendTrialCompleted, appendTrialStarted, appendTrialTask } from './events.ts'
export type { ChildRun, ChildRunRequest, VerifyOutcome, VerifyRequest } from './child.ts'
export type { TrialArgvRequest } from './transport.ts'
