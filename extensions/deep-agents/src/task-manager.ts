/**
 * TaskManager
 *
 * Manages autonomous agent task planning and progress tracking via a
 * PLAN.md file stored in the agent workspace.
 *
 * The file format is human-readable markdown so an operator can inspect,
 * edit, or override the plan at any point:
 *
 * ```markdown
 * # Plan: <goal>
 *
 * _Saved: 2026-04-28T03:00:00.000Z_
 *
 * ## Tasks
 *
 * - [ ] T-001 · First task description
 * - [x] T-002 · Completed task
 * - [~] T-003 · In-progress task
 * - [!] T-004 · Failed task
 * - [-] T-005 · Blocked task
 * ```
 *
 * Checkbox legend: `[ ]` pending, `[x]` done, `[~]` in-progress, `[!]` failed, `[-]` blocked.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { Plan, Task, TaskStatus, TaskStatusUpdate } from "./types.js";

export const PLAN_FILENAME = "PLAN.md";

const STATUS_CHECKBOX: Record<TaskStatus, string> = {
  pending: "[ ]",
  "in-progress": "[~]",
  done: "[x]",
  failed: "[!]",
  blocked: "[-]",
};

const CHECKBOX_STATUS: Record<string, TaskStatus> = {
  "[ ]": "pending",
  "[~]": "in-progress",
  "[x]": "done",
  "[!]": "failed",
  "[-]": "blocked",
};

// ---------------------------------------------------------------------------
// Path helper
// ---------------------------------------------------------------------------

export function resolvePlanPath(workspaceDir: string): string {
  return path.join(workspaceDir, PLAN_FILENAME);
}

// ---------------------------------------------------------------------------
// Serialisation helpers
// ---------------------------------------------------------------------------

function serializeTask(task: Task): string {
  const cb = STATUS_CHECKBOX[task.status] ?? STATUS_CHECKBOX.pending;
  let line = `- ${cb} ${task.id} · ${task.description}`;
  if (task.result) {
    line += `\n  > Result: ${task.result.replace(/\n/g, " ")}`;
  }
  if (task.dependsOn && task.dependsOn.length > 0) {
    line += `\n  > Depends on: ${task.dependsOn.join(", ")}`;
  }
  if (task.updatedAt) {
    line += `\n  > Updated: ${task.updatedAt}`;
  }
  return line;
}

function serializePlan(plan: Plan): string {
  const lines: string[] = [
    `# Plan: ${plan.goal}`,
    "",
    `_Saved: ${plan.savedAt}_`,
    "",
    "## Tasks",
    "",
    ...plan.tasks.map((t) => serializeTask(t)),
    "",
  ];
  return lines.join("\n");
}

function parseTaskLine(line: string): Task | null {
  const match = line.match(/^- (\[.\]) (\S+) · (.+)$/);
  if (!match) {
    return null;
  }
  const [, checkboxRaw, id, description] = match;
  const checkbox = checkboxRaw ?? "";
  const status: TaskStatus = CHECKBOX_STATUS[checkbox] ?? "pending";
  return { id: id ?? "", description: description ?? "", status };
}

function parsePlanMarkdown(raw: string): Plan {
  const lines = raw.split("\n");
  const goal = (lines.find((l) => l.startsWith("# Plan:")) ?? "").replace(/^# Plan:\s*/, "").trim();

  const savedMatch = raw.match(/_Saved: ([^_]+)_/);
  const savedAt = savedMatch?.[1]?.trim() ?? new Date().toISOString();

  const tasks: Task[] = [];
  let currentTask: Task | null = null;

  for (const line of lines) {
    const task = parseTaskLine(line.trim());
    if (task) {
      if (currentTask) {
        tasks.push(currentTask);
      }
      currentTask = task;
    } else if (currentTask) {
      const resultMatch = line.match(/^\s*>\s*Result:\s*(.+)$/);
      if (resultMatch) {
        currentTask.result = resultMatch[1]?.trim();
        continue;
      }
      const dependsMatch = line.match(/^\s*>\s*Depends on:\s*(.+)$/);
      if (dependsMatch) {
        currentTask.dependsOn = (dependsMatch[1] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        continue;
      }
      const updatedMatch = line.match(/^\s*>\s*Updated:\s*(.+)$/);
      if (updatedMatch) {
        currentTask.updatedAt = updatedMatch[1]?.trim();
      }
    }
  }
  if (currentTask) {
    tasks.push(currentTask);
  }

  return { goal, tasks, savedAt };
}

// ---------------------------------------------------------------------------
// TaskManager
// ---------------------------------------------------------------------------

export class TaskManager {
  readonly workspaceDir: string;

  constructor(workspaceDir: string) {
    this.workspaceDir = workspaceDir;
  }

  // -------------------------------------------------------------------------
  // CRUD
  // -------------------------------------------------------------------------

  /**
   * Read the current PLAN.md.
   * Returns `null` if the file does not exist yet.
   */
  async readPlan(): Promise<Plan | null> {
    const filePath = resolvePlanPath(this.workspaceDir);
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      return parsePlanMarkdown(raw);
    } catch {
      return null;
    }
  }

  /**
   * Write a new plan to PLAN.md, replacing any existing content.
   */
  async writePlan(plan: Plan): Promise<void> {
    const filePath = resolvePlanPath(this.workspaceDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, serializePlan(plan), "utf-8");
  }

  /**
   * Create and persist a brand-new plan from a goal string and an ordered
   * list of task descriptions.
   *
   * Task ids are auto-generated as T-001, T-002, … unless explicit ids are
   * provided in the `tasks` array.
   */
  async createPlan(goal: string, taskDescriptions: string[]): Promise<Plan> {
    const savedAt = new Date().toISOString();
    const tasks: Task[] = taskDescriptions.map((description, idx) => ({
      id: `T-${String(idx + 1).padStart(3, "0")}`,
      description,
      status: "pending" as TaskStatus,
    }));
    const plan: Plan = { goal, tasks, savedAt };
    await this.writePlan(plan);
    return plan;
  }

  // -------------------------------------------------------------------------
  // Task-level updates
  // -------------------------------------------------------------------------

  /**
   * Update the status (and optional result) of one or more tasks.
   * The updated plan is persisted back to PLAN.md.
   *
   * @throws Error if the plan does not exist or a task id is not found.
   */
  async updateTaskStatus(updates: TaskStatusUpdate[]): Promise<Plan> {
    const plan = await this.readPlan();
    if (!plan) {
      throw new Error("No PLAN.md found. Create a plan first.");
    }

    const updatedAt = new Date().toISOString();
    for (const update of updates) {
      const task = plan.tasks.find((t) => t.id === update.id);
      if (!task) {
        throw new Error(`Task ${update.id} not found in PLAN.md`);
      }
      task.status = update.status;
      if (update.result !== undefined) {
        task.result = update.result;
      }
      task.updatedAt = updatedAt;
    }

    plan.savedAt = new Date().toISOString();
    await this.writePlan(plan);
    return plan;
  }

  /**
   * Append a new task to the existing plan.
   * The plan is persisted after the addition.
   *
   * @throws Error if no PLAN.md exists yet.
   */
  async addTask(description: string, dependsOn?: string[]): Promise<Task> {
    const plan = await this.readPlan();
    if (!plan) {
      throw new Error("No PLAN.md found. Create a plan first.");
    }
    const nextIndex = plan.tasks.length + 1;
    const newTask: Task = {
      id: `T-${String(nextIndex).padStart(3, "0")}`,
      description,
      status: "pending",
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
    };
    plan.tasks.push(newTask);
    plan.savedAt = new Date().toISOString();
    await this.writePlan(plan);
    return newTask;
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  /**
   * Return the first pending task whose dependencies (if any) are all done.
   * Returns `null` if there are no eligible tasks.
   */
  async getNextTask(): Promise<Task | null> {
    const plan = await this.readPlan();
    if (!plan) {
      return null;
    }
    const doneIds = new Set(plan.tasks.filter((t) => t.status === "done").map((t) => t.id));

    for (const task of plan.tasks) {
      if (task.status !== "pending") {
        continue;
      }
      const depsReady = !task.dependsOn || task.dependsOn.every((dep) => doneIds.has(dep));
      if (depsReady) {
        return task;
      }
    }
    return null;
  }

  /**
   * Return a summary string of the current plan's progress.
   */
  async getSummary(): Promise<string> {
    const plan = await this.readPlan();
    if (!plan) {
      return "No plan found.";
    }
    const counts = { pending: 0, "in-progress": 0, done: 0, failed: 0, blocked: 0 };
    for (const t of plan.tasks) {
      counts[t.status] = (counts[t.status] ?? 0) + 1;
    }
    const total = plan.tasks.length;
    return [
      `Goal: ${plan.goal}`,
      `Tasks: ${total} total – ${counts.done} done, ${counts["in-progress"]} in-progress, ${counts.pending} pending, ${counts.failed} failed, ${counts.blocked} blocked`,
    ].join(" | ");
  }
}
