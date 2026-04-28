/**
 * MemoryManager
 *
 * Handles two tiers of agent memory with file-based persistence:
 *
 * Short-term memory  – daily log files at `<workspaceDir>/memory/YYYY-MM-DD.md`.
 *                      Each session's relevant events are appended as bullet items.
 *
 * Long-term memory   – a single MEMORY.md file at `<workspaceDir>/MEMORY.md`.
 *                      Persists preferences, rules, distilled learnings.
 *
 * Both storage locations are human-readable markdown so the operator can
 * inspect and edit them at any time without special tooling.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { LongTermMemory, ShortTermEntry } from "./types.js";

export const LONG_TERM_MEMORY_FILENAME = "MEMORY.md";
export const SHORT_TERM_MEMORY_DIR = "memory";
export const DREAMS_FILENAME = "DREAMS.md";

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

export function resolveMemoryDir(workspaceDir: string): string {
  return path.join(workspaceDir, SHORT_TERM_MEMORY_DIR);
}

export function resolveShortTermPath(workspaceDir: string, date: string): string {
  return path.join(workspaceDir, SHORT_TERM_MEMORY_DIR, `${date}.md`);
}

export function resolveLongTermPath(workspaceDir: string): string {
  return path.join(workspaceDir, LONG_TERM_MEMORY_FILENAME);
}

export function resolveDreamsPath(workspaceDir: string): string {
  return path.join(workspaceDir, DREAMS_FILENAME);
}

/** Format a Date as YYYY-MM-DD in local time. */
export function formatDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ---------------------------------------------------------------------------
// MemoryManager
// ---------------------------------------------------------------------------

export class MemoryManager {
  readonly workspaceDir: string;

  constructor(workspaceDir: string) {
    this.workspaceDir = workspaceDir;
  }

  // -------------------------------------------------------------------------
  // Short-term memory
  // -------------------------------------------------------------------------

  /**
   * Append one or more entries to today's daily short-term log.
   * Creates the file (and memory/ directory) if they do not exist yet.
   */
  async appendShortTermMemory(entries: ShortTermEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    const date = formatDate();
    const filePath = resolveShortTermPath(this.workspaceDir, date);
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    // Build lines to append. If the file is new, add a header line first.
    let fileExists = true;
    try {
      await fs.access(filePath);
    } catch {
      fileExists = false;
    }

    const lines: string[] = [];
    if (!fileExists) {
      lines.push(`# ${date}`, "");
    }
    for (const entry of entries) {
      lines.push(`- [${entry.timestamp}] ${entry.content}`);
    }
    lines.push("");

    await fs.appendFile(filePath, lines.join("\n"), "utf-8");
  }

  /**
   * Read short-term memory files for the given number of past days (including today).
   * Returns entries in ascending date order.
   */
  async readShortTermMemory(lookbackDays = 2): Promise<Array<{ date: string; content: string }>> {
    const result: Array<{ date: string; content: string }> = [];
    const today = new Date();
    for (let i = lookbackDays - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const date = formatDate(d);
      const filePath = resolveShortTermPath(this.workspaceDir, date);
      try {
        const content = await fs.readFile(filePath, "utf-8");
        if (content.trim()) {
          result.push({ date, content });
        }
      } catch {
        // File does not exist for this day – skip silently.
      }
    }
    return result;
  }

  /**
   * List all available short-term log dates in the memory/ directory.
   * Returns dates sorted ascending.
   */
  async listShortTermDates(): Promise<string[]> {
    const dir = resolveMemoryDir(this.workspaceDir);
    try {
      const entries = await fs.readdir(dir);
      return entries
        .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
        .map((name) => name.slice(0, 10))
        .sort();
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // Long-term memory
  // -------------------------------------------------------------------------

  /**
   * Read the current MEMORY.md.
   * Returns `null` if the file does not exist yet.
   */
  async readLongTermMemory(): Promise<LongTermMemory | null> {
    const filePath = resolveLongTermPath(this.workspaceDir);
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      return { raw };
    } catch {
      return null;
    }
  }

  /**
   * Overwrite MEMORY.md with the supplied markdown content.
   * Creates the file if it does not exist.
   */
  async writeLongTermMemory(content: string): Promise<void> {
    const filePath = resolveLongTermPath(this.workspaceDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, "utf-8");
  }

  /**
   * Append a block of text to MEMORY.md.
   * Adds a blank separator line before the new content if the file already exists.
   */
  async appendLongTermMemory(content: string): Promise<void> {
    const existing = await this.readLongTermMemory();
    if (existing === null) {
      await this.writeLongTermMemory(content);
      return;
    }
    const separator = existing.raw.endsWith("\n\n") ? "" : "\n\n";
    await fs.appendFile(resolveLongTermPath(this.workspaceDir), `${separator}${content}`, "utf-8");
  }

  // -------------------------------------------------------------------------
  // DREAMS.md
  // -------------------------------------------------------------------------

  /**
   * Append an entry to DREAMS.md (the human-readable audit trail of dreaming sweeps).
   */
  async appendDreams(content: string): Promise<void> {
    const filePath = resolveDreamsPath(this.workspaceDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    let existing = "";
    try {
      existing = await fs.readFile(filePath, "utf-8");
    } catch {
      // Start fresh.
    }
    const separator = existing && !existing.endsWith("\n\n") ? "\n\n" : "";
    await fs.appendFile(filePath, `${separator}${content}`, "utf-8");
  }
}
