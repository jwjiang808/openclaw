/**
 * AgentOrchestrator
 *
 * The main routing layer for the deep-agents architecture.
 *
 * Responsibilities:
 * - Accepts a high-level goal and a pre-existing plan (or creates one).
 * - Iterates through the plan's pending tasks and dispatches each to a
 *   subagent via `runEmbeddedPiAgent`.
 * - Injects short-term and/or long-term memory context into the subagent
 *   prompt so each run starts with relevant background knowledge.
 * - Records subagent results back into the plan (updating task status).
 * - Respects a max-concurrency limit (sequential by default).
 * - Returns a full run result including the final plan state.
 *
 * All side-effects on the filesystem are delegated to MemoryManager and
 * TaskManager so this class remains testable with mocked dependencies.
 */

import type { MemoryManager } from "./memory-manager.js";
import type { TaskManager } from "./task-manager.js";
import type {
  OrchestratorRunParams,
  OrchestratorRunResult,
  Plan,
  SubagentResult,
  SubagentTask,
} from "./types.js";

export const DEFAULT_ORCHESTRATOR_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 1;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type OrchestratorRunEmbeddedPiAgentFn = (params: {
  sessionId: string;
  sessionFile: string;
  workspaceDir: string;
  config: unknown;
  prompt: string;
  timeoutMs: number;
  runId: string;
  provider?: string;
  model?: string;
  thinkLevel?: string;
  disableTools?: boolean;
}) => Promise<{
  payloads?: Array<{ text?: string; isError?: boolean }>;
}>;

export interface OrchestratorConfig {
  workspaceDir: string;
  defaultModel?: string;
  defaultProvider?: string;
  defaultTimeoutMs?: number;
  maxConcurrentSubagents?: number;
  sessionFileDir?: string;
  agentConfig?: unknown;
}

export interface OrchestratorDeps {
  memoryManager: MemoryManager;
  taskManager: TaskManager;
  runEmbeddedPiAgent?: OrchestratorRunEmbeddedPiAgentFn;
  nowMs?: () => number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function collectText(
  payloads: Array<{ text?: string; isError?: boolean }> | undefined,
): string {
  return (payloads ?? [])
    .filter((p) => !p.isError && typeof p.text === "string")
    .map((p) => p.text ?? "")
    .join("\n")
    .trim();
}

function buildSubagentPrompt(params: {
  task: SubagentTask;
  shortTermContext?: string;
  longTermContext?: string;
}): string {
  const sections: string[] = [];

  if (params.longTermContext) {
    sections.push("## Long-term memory context\n\n" + params.longTermContext.trim());
  }
  if (params.shortTermContext) {
    sections.push("## Recent activity context\n\n" + params.shortTermContext.trim());
  }
  sections.push("## Task\n\n" + params.task.description.trim());

  return sections.join("\n\n---\n\n");
}

function buildFinalSummary(plan: Plan, results: SubagentResult[]): string {
  const done = results.filter((r) => r.status === "ok").length;
  const failed = results.filter((r) => r.status === "error" || r.status === "timeout").length;
  return [
    `Goal: ${plan.goal}`,
    `Subagents run: ${results.length} (${done} ok, ${failed} failed)`,
    `Plan tasks done: ${plan.tasks.filter((t) => t.status === "done").length} / ${plan.tasks.length}`,
  ].join(" | ");
}

// ---------------------------------------------------------------------------
// AgentOrchestrator
// ---------------------------------------------------------------------------

export class AgentOrchestrator {
  private readonly config: OrchestratorConfig;
  private readonly deps: OrchestratorDeps;

  constructor(config: OrchestratorConfig, deps: OrchestratorDeps) {
    this.config = config;
    this.deps = deps;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Main entry point: plan and execute a goal.
   *
   * 1. If no existing plan is supplied, reads PLAN.md or asks the caller to
   *    provide one (planning step is intentionally left to the caller to keep
   *    this class from becoming an LLM planner itself).
   * 2. Iterates pending tasks and dispatches each to a subagent.
   * 3. Returns the final plan + all subagent results.
   */
  async run(params: OrchestratorRunParams): Promise<OrchestratorRunResult> {
    const workspaceDir = params.workspaceDir ?? this.config.workspaceDir;

    // Resolve or initialize plan.
    let plan: Plan;
    if (params.existingPlan) {
      plan = params.existingPlan;
    } else {
      const existing = await this.deps.taskManager.readPlan();
      if (existing) {
        plan = existing;
      } else {
        // No plan: create a single-task plan for the whole goal.
        plan = await this.deps.taskManager.createPlan(params.goal, [params.goal]);
      }
    }

    // Build memory context strings (once per run, not per subagent, for efficiency).
    const [shortTermContext, longTermContext] = await Promise.all([
      this.loadShortTermContext(),
      this.loadLongTermContext(),
    ]);

    const subagentResults: SubagentResult[] = [];
    const maxConcurrent =
      this.config.maxConcurrentSubagents ?? DEFAULT_MAX_CONCURRENT_SUBAGENTS;

    // Run tasks respecting maxConcurrent (simple sequential gate for safety).
    const pendingTasks = plan.tasks.filter(
      (t) => t.status === "pending" || t.status === "in-progress",
    );

    for (let i = 0; i < pendingTasks.length; i += maxConcurrent) {
      const batch = pendingTasks.slice(i, i + maxConcurrent);
      const batchResults = await Promise.all(
        batch.map((task) =>
          this.runSubagentTask(
            {
              taskId: task.id,
              description: task.description,
              provider: this.config.defaultProvider,
              model: this.config.defaultModel,
              timeoutMs: this.config.defaultTimeoutMs ?? DEFAULT_ORCHESTRATOR_TIMEOUT_MS,
              injectShortTermMemory: true,
              injectLongTermMemory: true,
            },
            { shortTermContext, longTermContext, workspaceDir },
          ),
        ),
      );

      // Persist task status updates.
      await this.deps.taskManager.updateTaskStatus(
        batchResults.map((r) => ({
          id: r.taskId,
          status: r.status === "ok" ? "done" : "failed",
          result: r.output.slice(0, 500),
        })),
      );

      subagentResults.push(...batchResults);
    }

    // Re-read plan with updated statuses.
    const finalPlan = (await this.deps.taskManager.readPlan()) ?? plan;
    const summary = buildFinalSummary(finalPlan, subagentResults);

    // Log a short-term memory entry with the run summary.
    await this.deps.memoryManager
      .appendShortTermMemory([
        {
          timestamp: new Date().toISOString(),
          content: `Orchestrator run complete. ${summary}`,
        },
      ])
      .catch(() => {
        // Non-fatal – best-effort.
      });

    return { plan: finalPlan, subagentResults, summary };
  }

  /**
   * Spawn a single subagent for a specific task outside of a full run loop.
   * Useful for targeted re-runs or ad-hoc task execution.
   */
  async spawnSubagent(task: SubagentTask): Promise<SubagentResult> {
    const [shortTermContext, longTermContext] = await Promise.all([
      task.injectShortTermMemory ? this.loadShortTermContext() : Promise.resolve(undefined),
      task.injectLongTermMemory ? this.loadLongTermContext() : Promise.resolve(undefined),
    ]);
    return this.runSubagentTask(task, {
      shortTermContext,
      longTermContext,
      workspaceDir: this.config.workspaceDir,
    });
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private async runSubagentTask(
    task: SubagentTask,
    ctx: {
      shortTermContext: string | undefined;
      longTermContext: string | undefined;
      workspaceDir: string;
    },
  ): Promise<SubagentResult> {
    const startMs = this.deps.nowMs ? this.deps.nowMs() : Date.now();
    const prompt = buildSubagentPrompt({
      task,
      shortTermContext: ctx.shortTermContext,
      longTermContext: ctx.longTermContext,
    });

    if (!this.deps.runEmbeddedPiAgent) {
      // No LLM runner: return a stub result so the rest of the flow works.
      return {
        taskId: task.taskId,
        status: "ok",
        output: `[stub] Task queued: ${task.description}`,
        durationMs: 0,
      };
    }

    const sessionId = `deep-agents-orchestrator-${task.taskId}-${startMs}`;
    const sessionFile = this.config.sessionFileDir
      ? `${this.config.sessionFileDir}/${sessionId}.json`
      : `/tmp/${sessionId}.json`;

    try {
      const result = await this.deps.runEmbeddedPiAgent({
        sessionId,
        sessionFile,
        workspaceDir: ctx.workspaceDir,
        config: this.config.agentConfig,
        prompt,
        timeoutMs: task.timeoutMs ?? this.config.defaultTimeoutMs ?? DEFAULT_ORCHESTRATOR_TIMEOUT_MS,
        runId: sessionId,
        provider: task.provider ?? this.config.defaultProvider,
        model: task.model ?? this.config.defaultModel,
        thinkLevel: task.thinkLevel,
        disableTools: false,
      });

      const output = collectText(result.payloads);
      const durationMs = (this.deps.nowMs ? this.deps.nowMs() : Date.now()) - startMs;

      if (!output) {
        return { taskId: task.taskId, status: "error", output: "Subagent returned empty output", durationMs };
      }

      return { taskId: task.taskId, status: "ok", output, durationMs };
    } catch (err) {
      const durationMs = (this.deps.nowMs ? this.deps.nowMs() : Date.now()) - startMs;
      const message = err instanceof Error ? err.message : String(err);
      const status = message.toLowerCase().includes("timeout") ? "timeout" : "error";
      return { taskId: task.taskId, status, output: message, durationMs };
    }
  }

  private async loadShortTermContext(): Promise<string | undefined> {
    try {
      const logs = await this.deps.memoryManager.readShortTermMemory(2);
      if (logs.length === 0) {
        return undefined;
      }
      return logs.map(({ date, content }) => `### ${date}\n\n${content.trim()}`).join("\n\n");
    } catch {
      return undefined;
    }
  }

  private async loadLongTermContext(): Promise<string | undefined> {
    try {
      const mem = await this.deps.memoryManager.readLongTermMemory();
      return mem?.raw ?? undefined;
    } catch {
      return undefined;
    }
  }
}
