/**
 * Experimental settings tuner: measures a small ladder of values for one Config
 * field of one composition row and proposes the Pareto winner. Provides
 * `ctx.settingsTuner`; the model-facing tool ships in the separate `./tools`
 * function plugin so mounting both cannot mount the service twice.
 * @module @deepseek-ai/dsh-settings-tuner
 */

export type * from './types.ts'
export { SettingsTunerService, Config, SERVICE_KEY } from './service.ts'
export { SettingsTunerService as default } from './service.ts'
export { configPathSegments, configValueAt, sameJsonValue, withConfigValue } from './config-path.ts'
export { armOverlay, formatDelta, formatMeasure, isAdmissible, markAdmissible, selectWinner } from './tune.ts'
export { NOTICE_TEXT_MAX_CHARS, renderProposalReason, renderTuneNotice, tuneNoticeSummary } from './notice.ts'
export type { TuneComparison } from './notice.ts'
