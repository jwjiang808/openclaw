/**
 * Shared types and interfaces for the deep-agents plugin.
 *
 * All four core modules (MemoryManager, Dreamer, TaskManager, AgentOrchestrator)
 * import from here rather than redefining their own overlapping shapes.
 */

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

/** An entry appended to a daily short-term log. */
export interface ShortTermEntry {
  /** ISO-8601 timestamp of the entry. */
  timestamp: string;
  /** The content of the log entry. */
  content: string;
}

/** The full state of long-term memory as loaded from MEMORY.md. */
export interface LongTermMemory {
  /** Raw markdown content of the MEMORY.md file. */
  raw: string;
}

// ---------------------------------------------------------------------------
// Dreaming
// ---------------------------------------------------------------------------

/** Result of a single dreaming sweep. */
export interface DreamerSweepResult {
  /** Number of daily log files processed. */
  logsProcessed: number;
  /** Whether a new MEMORY.md entry was written. */
  memoryUpdated: boolean;
  /** Whether a DREAMS.md entry was written. */
  dreamsUpdated: boolean;
  /** ISO-8601 timestamp the sweep ran. */
  sweepAt: string;
  /** Any non-fatal warning messages produced during the sweep. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type TaskStatus = "pending" | "in-progress" | "done" | "failed" | "blocked";

export interface Task {
  /** Unique identifier within this plan (e.g. "T-001"). */
  id: string;
  /** Human-readable task description. */
  description: string;
  /** Current status. */
  status: TaskStatus;
  /** Optional sub-task ids that must be completed before this task starts. */
  dependsOn?: string[];
  /** Optional result or outcome produced when this task completed. */
  result?: string;
  /** ISO-8601 timestamp when the task was last updated. */
  updatedAt?: string;
}

export interface Plan {
  /** High-level goal for this plan. */
  goal: string;
  /** Ordered list of tasks. */
  tasks: Task[];
  /** ISO-8601 timestamp when this plan was created or last saved. */
  savedAt: string;
}

export type TaskStatusUpdate = Pick<Task, "id" | "status"> & { result?: string };

// ---------------------------------------------------------------------------
// Agent Orchestrator
// ---------------------------------------------------------------------------

export interface SubagentTask {
  /** Short identifier for this subtask (should match a Task id from the plan). */
  taskId: string;
  /** Task description that becomes the subagent prompt. */
  description: string;
  /** Optional provider override (e.g. "anthropic"). */
  provider?: string;
  /** Optional model override (e.g. "claude-sonnet-4"). */
  model?: string;
  /** Optional thinking level override. */
  thinkLevel?: string;
  /** Timeout for this subagent run in milliseconds. */
  timeoutMs?: number;
  /** Whether to inject short-term memory context into the subagent prompt. */
  injectShortTermMemory?: boolean;
  /** Whether to inject long-term memory context into the subagent prompt. */
  injectLongTermMemory?: boolean;
}

export interface SubagentResult {
  taskId: string;
  status: "ok" | "error" | "timeout";
  output: string;
  durationMs: number;
}

export interface OrchestratorRunParams {
  /** Top-level goal to plan and execute. */
  goal: string;
  /** Optional existing plan to resume rather than regenerating. */
  existingPlan?: Plan;
  /** Override the workspace directory for this run. */
  workspaceDir?: string;
}

export interface OrchestratorRunResult {
  plan: Plan;
  subagentResults: SubagentResult[];
  summary: string;
}
