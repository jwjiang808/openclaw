/**
 * Dreamer – Evolution Engine
 *
 * A background cron-driven sweep that reads recent short-term daily logs,
 * uses a small embedded LLM call to distil the most relevant learnings, and
 * promotes those learnings into the long-term MEMORY.md.
 *
 * A DREAMS.md audit trail is always written so a human operator can inspect
 * and override what the system decided to remember.
 *
 * Design notes:
 * - The sweep is intentionally conservative: it only writes to MEMORY.md when
 *   the LLM produces a non-empty, parsable distillation.
 * - All errors are caught and surfaced as warnings so a single bad LLM run
 *   never brings down the main agent loop.
 */

import type { MemoryManager } from "./memory-manager.js";
import type { DreamerSweepResult } from "./types.js";

export const DEFAULT_DREAMER_LOOKBACK_DAYS = 2;
export const DEFAULT_DREAMER_TIMEOUT_MS = 60_000;

export const DREAMER_SYSTEM_PROMPT = [
  "You are a memory consolidation assistant.",
  "Given a set of daily agent log entries, extract the most important learnings,",
  "user preferences, constraints, or reusable facts worth keeping in long-term memory.",
  "Output ONLY the relevant facts as a compact markdown bullet list.",
  "Skip trivial, ephemeral, or already-known information.",
  "If there is nothing worth keeping, output the single word: NOTHING",
].join(" ");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DreamerRunEmbeddedPiAgentFn = (params: {
  sessionId: string;
  sessionFile: string;
  workspaceDir: string;
  config: unknown;
  prompt: string;
  timeoutMs: number;
  runId: string;
  provider?: string;
  model?: string;
  disableTools?: boolean;
}) => Promise<{
  payloads?: Array<{ text?: string; isError?: boolean }>;
}>;

export interface DreamerConfig {
  lookbackDays?: number;
  model?: string;
  provider?: string;
  timeoutMs?: number;
  workspaceDir: string;
}

export interface DreamerDeps {
  memoryManager: MemoryManager;
  runEmbeddedPiAgent?: DreamerRunEmbeddedPiAgentFn;
  sessionFileDir?: string;
  agentConfig?: unknown;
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

function isNothingResponse(text: string): boolean {
  return text.trim().toUpperCase() === "NOTHING";
}

function buildDistillationPrompt(logs: Array<{ date: string; content: string }>): string {
  const sections = logs
    .map(({ date, content }) => `## Daily log: ${date}\n\n${content.trim()}`)
    .join("\n\n---\n\n");
  return `${DREAMER_SYSTEM_PROMPT}\n\n${sections}`;
}

function formatDreamsEntry(params: {
  sweepAt: string;
  logsProcessed: number;
  distillation: string | null;
  warnings: string[];
}): string {
  const lines: string[] = [`## Dreaming sweep – ${params.sweepAt}`, ""];
  if (params.distillation) {
    lines.push("### Promoted to long-term memory", "", params.distillation, "");
  } else {
    lines.push("_No new information to promote._", "");
  }
  if (params.warnings.length > 0) {
    lines.push("### Warnings", "");
    for (const w of params.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push("");
  }
  lines.push(`_Logs processed: ${params.logsProcessed}_`, "");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Dreamer
// ---------------------------------------------------------------------------

export class Dreamer {
  private readonly config: DreamerConfig;
  private readonly deps: DreamerDeps;

  constructor(config: DreamerConfig, deps: DreamerDeps) {
    this.config = config;
    this.deps = deps;
  }

  /**
   * Run a single dreaming sweep.
   *
   * 1. Reads recent short-term logs.
   * 2. If a LLM runner is available, asks it to distil learnings.
   * 3. Appends distilled learnings to MEMORY.md.
   * 4. Appends an audit entry to DREAMS.md.
   */
  async sweep(): Promise<DreamerSweepResult> {
    const nowMs = this.deps.nowMs ? this.deps.nowMs() : Date.now();
    const sweepAt = new Date(nowMs).toISOString();
    const warnings: string[] = [];

    const lookbackDays = this.config.lookbackDays ?? DEFAULT_DREAMER_LOOKBACK_DAYS;
    let logs: Array<{ date: string; content: string }> = [];
    try {
      logs = await this.deps.memoryManager.readShortTermMemory(lookbackDays);
    } catch (err) {
      warnings.push(`Failed to read short-term logs: ${formatError(err)}`);
    }

    if (logs.length === 0) {
      await this.deps.memoryManager.appendDreams(
        formatDreamsEntry({ sweepAt, logsProcessed: 0, distillation: null, warnings }),
      );
      return { logsProcessed: 0, memoryUpdated: false, dreamsUpdated: true, sweepAt, warnings };
    }

    let distillation: string | null = null;

    if (this.deps.runEmbeddedPiAgent) {
      try {
        distillation = await this.runDistillation(logs, sweepAt);
      } catch (err) {
        warnings.push(`Distillation LLM call failed: ${formatError(err)}`);
      }
    } else {
      // No LLM available – produce a verbatim summary so the sweep still runs.
      distillation = logs
        .flatMap(({ date, content }) => [
          `### From ${date}`,
          ...content
            .split("\n")
            .filter((l) => l.trim().startsWith("- "))
            .slice(0, 10),
        ])
        .join("\n");
      if (!distillation.trim()) {
        distillation = null;
      }
    }

    let memoryUpdated = false;
    if (distillation && !isNothingResponse(distillation)) {
      try {
        const heading = `## Memory update – ${sweepAt}\n\n`;
        await this.deps.memoryManager.appendLongTermMemory(`${heading}${distillation}`);
        memoryUpdated = true;
      } catch (err) {
        warnings.push(`Failed to write MEMORY.md: ${formatError(err)}`);
      }
    }

    let dreamsUpdated = false;
    try {
      await this.deps.memoryManager.appendDreams(
        formatDreamsEntry({
          sweepAt,
          logsProcessed: logs.length,
          distillation: distillation && !isNothingResponse(distillation) ? distillation : null,
          warnings,
        }),
      );
      dreamsUpdated = true;
    } catch (err) {
      warnings.push(`Failed to write DREAMS.md: ${formatError(err)}`);
    }

    return {
      logsProcessed: logs.length,
      memoryUpdated,
      dreamsUpdated,
      sweepAt,
      warnings,
    };
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private async runDistillation(
    logs: Array<{ date: string; content: string }>,
    sweepAt: string,
  ): Promise<string | null> {
    const runEmbeddedPiAgent = this.deps.runEmbeddedPiAgent;
    if (!runEmbeddedPiAgent) {
      return null;
    }
    const prompt = buildDistillationPrompt(logs);
    const sessionId = `deep-agents-dreamer-${sweepAt}`;
    const sessionFile = this.deps.sessionFileDir
      ? `${this.deps.sessionFileDir}/dreamer-session.json`
      : `/tmp/dreamer-session-${Date.now()}.json`;

    const result = await runEmbeddedPiAgent({
      sessionId,
      sessionFile,
      workspaceDir: this.config.workspaceDir,
      config: this.deps.agentConfig,
      prompt,
      timeoutMs: this.config.timeoutMs ?? DEFAULT_DREAMER_TIMEOUT_MS,
      runId: sessionId,
      provider: this.config.provider,
      model: this.config.model,
      disableTools: true,
    });

    const text = collectText(result.payloads);
    if (!text || isNothingResponse(text)) {
      return null;
    }
    return text;
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
