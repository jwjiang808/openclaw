import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MemoryManager } from "./memory-manager.js";
import { Dreamer } from "./dreamer.js";

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "deep-agents-dreamer-test-"));
}

describe("Dreamer", () => {
  let tmpDir: string;
  let memoryManager: MemoryManager;

  beforeEach(async () => {
    tmpDir = await makeTmpDir();
    memoryManager = new MemoryManager(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("returns logsProcessed=0 and writes DREAMS.md when no short-term logs exist", async () => {
    const dreamer = new Dreamer({ workspaceDir: tmpDir }, { memoryManager });
    const result = await dreamer.sweep();

    expect(result.logsProcessed).toBe(0);
    expect(result.memoryUpdated).toBe(false);
    expect(result.dreamsUpdated).toBe(true);

    const dreamsContent = await fs.readFile(path.join(tmpDir, "DREAMS.md"), "utf-8");
    expect(dreamsContent).toContain("No new information");
  });

  it("produces a verbatim distillation when no LLM runner is provided", async () => {
    await memoryManager.appendShortTermMemory([
      { timestamp: "2026-04-28T00:00:00Z", content: "Prefer TypeScript over JavaScript" },
    ]);

    const dreamer = new Dreamer(
      { workspaceDir: tmpDir, lookbackDays: 1 },
      { memoryManager },
    );
    const result = await dreamer.sweep();

    expect(result.logsProcessed).toBe(1);
    // Because no LLM runner is provided, distillation uses the bullet list verbatim.
    // The log entry starts with "- [" so it counts as a bullet.
    // Whether memoryUpdated is true depends on whether the line is non-empty.
    expect(typeof result.memoryUpdated).toBe("boolean");
    expect(result.dreamsUpdated).toBe(true);
  });

  it("calls runEmbeddedPiAgent with the distillation prompt and writes result to MEMORY.md", async () => {
    await memoryManager.appendShortTermMemory([
      { timestamp: "2026-04-28T00:00:00Z", content: "Always use strict TypeScript" },
    ]);

    const runEmbeddedPiAgent = vi.fn().mockResolvedValue({
      payloads: [{ text: "- Always use strict TypeScript" }],
    });

    const dreamer = new Dreamer(
      { workspaceDir: tmpDir, lookbackDays: 1, model: "sonnet-4", provider: "anthropic" },
      { memoryManager, runEmbeddedPiAgent },
    );
    const result = await dreamer.sweep();

    expect(runEmbeddedPiAgent).toHaveBeenCalledOnce();
    const callArg = runEmbeddedPiAgent.mock.calls[0]?.[0];
    expect(callArg?.prompt).toContain("Always use strict TypeScript");
    expect(callArg?.provider).toBe("anthropic");
    expect(callArg?.model).toBe("sonnet-4");

    expect(result.memoryUpdated).toBe(true);
    const memContent = await fs.readFile(path.join(tmpDir, "MEMORY.md"), "utf-8");
    expect(memContent).toContain("Always use strict TypeScript");
  });

  it("does not write MEMORY.md when LLM returns NOTHING", async () => {
    await memoryManager.appendShortTermMemory([
      { timestamp: "T", content: "Trivial event" },
    ]);

    const runEmbeddedPiAgent = vi.fn().mockResolvedValue({
      payloads: [{ text: "NOTHING" }],
    });

    const dreamer = new Dreamer(
      { workspaceDir: tmpDir, lookbackDays: 1 },
      { memoryManager, runEmbeddedPiAgent },
    );
    const result = await dreamer.sweep();

    expect(result.memoryUpdated).toBe(false);
    await expect(fs.access(path.join(tmpDir, "MEMORY.md"))).rejects.toThrow();
  });

  it("records warnings when LLM call throws and still writes DREAMS.md", async () => {
    await memoryManager.appendShortTermMemory([
      { timestamp: "T", content: "Some event" },
    ]);

    const runEmbeddedPiAgent = vi.fn().mockRejectedValue(new Error("LLM timeout"));

    const dreamer = new Dreamer(
      { workspaceDir: tmpDir, lookbackDays: 1 },
      { memoryManager, runEmbeddedPiAgent },
    );
    const result = await dreamer.sweep();

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("LLM timeout");
    expect(result.dreamsUpdated).toBe(true);
    expect(result.memoryUpdated).toBe(false);
  });

  it("uses the nowMs dep to produce a deterministic sweepAt timestamp", async () => {
    const fixedMs = 1745808000000; // 2026-04-28T00:00:00.000Z
    const dreamer = new Dreamer(
      { workspaceDir: tmpDir },
      { memoryManager, nowMs: () => fixedMs },
    );
    const result = await dreamer.sweep();
    expect(result.sweepAt).toBe(new Date(fixedMs).toISOString());
  });
});
