/**
 * Public types of the candidate store: the lifecycle record, the environment a
 * candidate was validated in and the diff a recall reports, the measurements
 * that allow promotion, and the service requests and results.
 * @module @deepseek-ai/dsh-candidate-store/types
 */

/**
 * The artifact ladder class a candidate was proposed as. The store promotes
 * only `skill`, because its activation target is a scanned skills directory.
 */
export type CandidateClass = 'skill' | 'script' | 'note'

/**
 * Lifecycle state of one candidate.
 *
 * `proposed` is a record and a draft body invisible to the model; `measured`
 * carries a trial result or a human approval; `active` is written into the
 * scanned skills directory; `stale` is still active but past its staleness age;
 * `archived` is out of the directory with its body and evidence retained;
 * `recalled` is an archived candidate whose pattern recurred, and the recall
 * proposes a new record rather than reactivating this one.
 */
export type CandidateState = 'proposed' | 'measured' | 'active' | 'stale' | 'archived' | 'recalled'

/** Why a candidate was promoted: a qualifying trial result or a human approval. */
export type PromotionReason = 'measured' | 'human-approved'

/** An aspect of the validation environment a recall compared. */
export type EnvironmentAspect = 'projectRoot' | 'commandShapes' | 'toolVersions'

/**
 * The environment a candidate was derived and validated in. A recall compares
 * this recording against the current environment and stores the diff as its
 * revalidation brief.
 */
export interface CandidateEnvironment {
  /** Absolute project root the candidate's occurrences shared. */
  readonly projectRoot: string
  /** Command shapes the candidate was derived from, in occurrence order. */
  readonly commandShapes: readonly string[]
  /** Tool versions the derivation recorded, by tool name. */
  readonly toolVersions: Readonly<Record<string, string>>
}

/** The caller-supplied evidence behind a proposal. */
export interface CandidateEvidence {
  /** Occurrences the pattern was observed with. */
  readonly occurrences: number
  /** Session ids holding those occurrences. */
  readonly sessions: readonly string[]
  /** Command shapes the occurrences shared. */
  readonly commandShapes: readonly string[]
  /** Tool versions recorded with the derivation; merged over the configured current versions. */
  readonly toolVersions?: Readonly<Record<string, string>> | undefined
  /** Free-form note about the derivation, retained with the evidence. */
  readonly note?: string | undefined
}

/**
 * The environment observed when a recall runs. A `projectRoot` of `null` means
 * the recorded root no longer resolves; the store never invents a replacement
 * path for a project it cannot see.
 */
export interface CurrentEnvironment {
  /** Project root observed now, or `null` when the recorded root no longer resolves. */
  readonly projectRoot: string | null
  /** Command shapes of the current environment, as the caller knows them. */
  readonly commandShapes: readonly string[]
  /** Tool versions this deployment currently runs, by tool name. */
  readonly toolVersions: Readonly<Record<string, string>>
}

/** A trial result attached as a measurement, before the store stamps it. */
export interface TrialMeasurementInput {
  /** Discriminates the measurement source. */
  readonly kind: 'trial'
  /** Identity of the executed trial. */
  readonly trialId: string
  /** Suite the trial ran. */
  readonly suiteId: string
  /** Candidate revision the trial executed. */
  readonly revisionId: string
  /** Baseline score the candidate was compared against, in `[0, 1]`. */
  readonly baselineScore: number
  /** Score the candidate revision reached, in `[0, 1]`. */
  readonly candidateScore: number
}

/** A human approval, before the store stamps it. */
export interface HumanApprovalInput {
  /** Discriminates the measurement source. */
  readonly kind: 'human-approval'
  /** Who approved the candidate; required because a person owns the judgement. */
  readonly approvedBy: string
  /** Why the person approved it, retained with the approval. */
  readonly note?: string | undefined
}

/** A measurement a caller attaches; the store records when it was attached. */
export type MeasurementInput = TrialMeasurementInput | HumanApprovalInput

/** A stored trial result with the attachment time. */
export interface TrialMeasurement extends TrialMeasurementInput {
  /** Unix epoch milliseconds the measurement was attached. */
  readonly measuredAt: number
}

/** A stored human approval with the attachment time. */
export interface HumanApproval extends HumanApprovalInput {
  /** Unix epoch milliseconds the approval was attached. */
  readonly approvedAt: number
}

/** A measurement that can allow promotion. */
export type CandidateMeasurement = TrialMeasurement | HumanApproval

/**
 * One candidate record. The body is not part of the record: `bodyPath` is the
 * root-relative path of the draft body on disk, and the evidence is mirrored
 * beside it in `evidence.json`.
 */
export interface CandidateRecord {
  /** Stable candidate identity; also the body directory name. */
  readonly id: string
  /** Pattern id the candidate was induced from, when the caller supplied one. */
  readonly patternId?: string | undefined
  /** Artifact-ladder class recorded at proposal. */
  readonly klass: CandidateClass
  /** Skill name used for the active `<name>/SKILL.md` layout. */
  readonly name: string
  /** One-line description written to the promoted skill's frontmatter. */
  readonly description: string
  /** Optional when-to-use line written to the promoted skill's frontmatter. */
  readonly whenToUse?: string | undefined
  /** Current lifecycle state. */
  readonly state: CandidateState
  /** Absolute project root the candidate belongs to. */
  readonly projectRoot: string
  /** Root-relative path of the draft body; the record never embeds the body. */
  readonly bodyPath: string
  /** Evidence retained with the candidate. */
  readonly evidence: CandidateEvidence
  /** Environment captured at proposal, diffed again by a recall. */
  readonly environment: CandidateEnvironment
  /** Most recently attached measurement, if any. */
  readonly measurement?: CandidateMeasurement | undefined
  /** Source that allowed the current activation, once promoted. */
  readonly promoteReason?: PromotionReason | undefined
  /** How many times this candidate's pattern has been recalled. */
  readonly recallCount: number
  /** Archived candidate this record was proposed from, when it came from a recall. */
  readonly recalledFrom?: string | undefined
  /**
   * Durable transition sequence: the store assigns one higher value on every
   * create and transition, and a higher value means more recent. This is the
   * only ordering authority; the timestamps are display data whose millisecond
   * resolution cannot order two transitions of one sweep. Absent on a record
   * written before the `candidate_store` domain reached version 2, and such a
   * record orders behind every sequenced one.
   */
  readonly sequence?: number | undefined
  /** Unix epoch milliseconds the candidate was proposed. */
  readonly createdAt: number
  /** Unix epoch milliseconds the record last changed. */
  readonly updatedAt: number
  /** Unix epoch milliseconds the candidate was last reported used. */
  readonly lastUsedAt: number
  /** Unix epoch milliseconds the current measurement was attached. */
  readonly measuredAt?: number | undefined
  /** Unix epoch milliseconds the candidate became active. */
  readonly activatedAt?: number | undefined
  /** Unix epoch milliseconds the candidate was marked stale. */
  readonly staleAt?: number | undefined
  /** Unix epoch milliseconds the candidate was archived. */
  readonly archivedAt?: number | undefined
  /** Unix epoch milliseconds the candidate was recalled. */
  readonly recalledAt?: number | undefined
}

/** One aspect of an environment diff. */
export interface ProjectRootDiff {
  /** Project root recorded when the candidate was validated. */
  readonly recorded: string
  /** Current project root, or `null` when the recorded root no longer resolves. */
  readonly current: string | null
}

/** The command-shape aspect of an environment diff. */
export interface CommandShapesDiff {
  /** Command shapes recorded with the candidate. */
  readonly recorded: readonly string[]
  /** Command shapes of the current environment. */
  readonly current: readonly string[]
}

/** One tool-version entry of an environment diff. */
export interface ToolVersionDiff {
  /** Tool name. */
  readonly name: string
  /** Version recorded with the candidate, or `null` when it recorded none. */
  readonly recorded: string | null
  /** Current version, or `null` when the current environment carries none. */
  readonly current: string | null
}

/**
 * The environment diff stored on a recall. `changed` names the aspects that
 * differ; a recorded tool version with no current counterpart also counts as
 * changed, while a current version the candidate never recorded does not.
 */
export interface EnvironmentDiff {
  /** Project root aspect. */
  readonly projectRoot: ProjectRootDiff
  /** Command-shape aspect. */
  readonly commandShapes: CommandShapesDiff
  /** Tool-version aspect, one entry per tool either side names. */
  readonly toolVersions: readonly ToolVersionDiff[]
  /** Aspects the diff found changed; empty when nothing drifted. */
  readonly changed: readonly EnvironmentAspect[]
}

/** One recall event, retained as the revalidation brief for the re-proposed candidate. */
export interface RecallRecord {
  /** Recall identity. */
  readonly id: string
  /** Pattern id the recall was requested for. */
  readonly patternId: string
  /** Archived candidate the recall re-proposed. */
  readonly recalledCandidateId: string
  /** Newly proposed candidate id. */
  readonly candidateId: string
  /** Recall count of the newly proposed candidate. */
  readonly recallCount: number
  /** Unix epoch milliseconds the recall happened. */
  readonly recalledAt: number
  /** Current environment the recorded one was compared against. */
  readonly environment: CurrentEnvironment
  /** Environment diff that becomes the revalidation brief. */
  readonly diff: EnvironmentDiff
  /** One-line summary of the diff, retained beside it for direct reading. */
  readonly brief: string
}

/** One sweep failure that did not abort the sweep. */
export interface SweepFailure {
  /** Candidate whose transition failed. */
  readonly candidateId: string
  /** Transition that failed. */
  readonly operation: 'archive' | 'delete'
  /** Failure message. */
  readonly reason: string
}

/** One stored sweep run. */
export interface SweepRecord {
  /** Sweep clock, Unix epoch milliseconds. */
  readonly sweptAt: number
  /** Candidates this sweep marked stale. */
  readonly markedStale: readonly string[]
  /** Candidates this sweep archived. */
  readonly archived: readonly string[]
  /** Candidates this sweep deleted. */
  readonly deleted: readonly string[]
  /** Eligible archived candidates left in place because deletion was not requested. */
  readonly deleteEligible: readonly string[]
  /** Per-candidate transition failures. */
  readonly failures: readonly SweepFailure[]
}

/** One sweep result: the stored record plus its identity. */
export interface SweepResult extends SweepRecord {
  /** Stored sweep id. */
  readonly sweepId: string
}

/** One proposal request; the caller supplies the body, the store never authors it. */
export interface ProposeRequest {
  /** Pattern id the candidate was induced from. */
  readonly patternId?: string | undefined
  /** Artifact-ladder class of the proposed body. */
  readonly klass: CandidateClass
  /** Skill name; must be a valid skill name because activation uses it as the directory name. */
  readonly name: string
  /** One-line description for the promoted skill's frontmatter. */
  readonly description: string
  /** Optional when-to-use line for the promoted skill's frontmatter. */
  readonly whenToUse?: string | undefined
  /** Complete artifact body, written to the draft body and later to `SKILL.md`. */
  readonly body: string
  /** Absolute project root the pattern occurs in. */
  readonly projectRoot: string
  /** Evidence behind the proposal. */
  readonly evidence: CandidateEvidence
}

/** One sweep request; the clock stays the first positional argument. */
export interface SweepRequest {
  /**
   * Explicitly request deletion of archived candidates older than
   * `deleteAfterDays` whose project is not active. A sweep without it deletes
   * nothing and reports those candidates in `deleteEligible`.
   */
  readonly deleteArchived?: boolean
}

/** One candidate query. */
export interface CandidateQuery {
  /** Keep only this state. */
  readonly state?: CandidateState | undefined
  /** Keep only candidates proposed from this pattern. */
  readonly patternId?: string | undefined
  /** Keep only candidates of this project root. */
  readonly projectRoot?: string | undefined
  /** Maximum records to return, most recently transitioned first; omitted returns every match. */
  readonly limit?: number | undefined
}
