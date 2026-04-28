import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MemoryManager, formatDate } from "./memory-manager.js";

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "deep-agents-memory-test-"));
}

describe("MemoryManager", () => {
  let tmpDir: string;
  let manager: MemoryManager;

  beforeEach(async () => {
    tmpDir = await makeTmpDir();
    manager = new MemoryManager(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // formatDate
  // -------------------------------------------------------------------------

  describe("formatDate", () => {
    it("formats a date as YYYY-MM-DD", () => {
      const d = new Date(2026, 3, 28); // April 28 2026 (month is 0-indexed)
      expect(formatDate(d)).toBe("2026-04-28");
    });

    it("pads month and day with a leading zero", () => {
      const d = new Date(2026, 0, 5); // January 5
      expect(formatDate(d)).toBe("2026-01-05");
    });
  });

  // -------------------------------------------------------------------------
  // Short-term memory
  // -------------------------------------------------------------------------

  describe("appendShortTermMemory", () => {
    it("creates memory dir and daily file on first write", async () => {
      await manager.appendShortTermMemory([
        { timestamp: "2026-04-28T01:00:00.000Z", content: "Hello world" },
      ]);
      const today = formatDate();
      const filePath = path.join(tmpDir, "memory", `${today}.md`);
      const content = await fs.readFile(filePath, "utf-8");
      expect(content).toContain("Hello world");
      expect(content).toContain(`# ${today}`);
    });

    it("appends multiple entries to the daily file", async () => {
      await manager.appendShortTermMemory([
        { timestamp: "T1", content: "Entry one" },
        { timestamp: "T2", content: "Entry two" },
      ]);
      const today = formatDate();
      const filePath = path.join(tmpDir, "memory", `${today}.md`);
      const content = await fs.readFile(filePath, "utf-8");
      expect(content).toContain("Entry one");
      expect(content).toContain("Entry two");
    });

    it("does not write when entries array is empty", async () => {
      await manager.appendShortTermMemory([]);
      const today = formatDate();
      const filePath = path.join(tmpDir, "memory", `${today}.md`);
      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it("does not repeat the header on subsequent writes to the same file", async () => {
      await manager.appendShortTermMemory([{ timestamp: "T1", content: "First" }]);
      await manager.appendShortTermMemory([{ timestamp: "T2", content: "Second" }]);
      const today = formatDate();
      const content = await fs.readFile(
        path.join(tmpDir, "memory", `${today}.md`),
        "utf-8",
      );
      // Header should appear exactly once.
      expect(content.split(`# ${today}`).length - 1).toBe(1);
    });
  });

  describe("readShortTermMemory", () => {
    it("returns empty array when no files exist", async () => {
      const result = await manager.readShortTermMemory(3);
      expect(result).toEqual([]);
    });

    it("reads today's file when present", async () => {
      await manager.appendShortTermMemory([{ timestamp: "T", content: "test content" }]);
      const result = await manager.readShortTermMemory(1);
      expect(result).toHaveLength(1);
      expect(result[0]?.content).toContain("test content");
    });
  });

  describe("listShortTermDates", () => {
    it("returns empty array when memory dir does not exist", async () => {
      const dates = await manager.listShortTermDates();
      expect(dates).toEqual([]);
    });

    it("returns sorted dates matching YYYY-MM-DD.md files", async () => {
      const memDir = path.join(tmpDir, "memory");
      await fs.mkdir(memDir, { recursive: true });
      await fs.writeFile(path.join(memDir, "2026-04-26.md"), "a", "utf-8");
      await fs.writeFile(path.join(memDir, "2026-04-28.md"), "b", "utf-8");
      await fs.writeFile(path.join(memDir, "2026-04-27.md"), "c", "utf-8");
      await fs.writeFile(path.join(memDir, "not-a-date.md"), "d", "utf-8");

      const dates = await manager.listShortTermDates();
      expect(dates).toEqual(["2026-04-26", "2026-04-27", "2026-04-28"]);
    });
  });

  // -------------------------------------------------------------------------
  // Long-term memory
  // -------------------------------------------------------------------------

  describe("readLongTermMemory", () => {
    it("returns null when MEMORY.md does not exist", async () => {
      const result = await manager.readLongTermMemory();
      expect(result).toBeNull();
    });

    it("returns raw content when file exists", async () => {
      await fs.writeFile(path.join(tmpDir, "MEMORY.md"), "# Memory\n- Fact one\n", "utf-8");
      const result = await manager.readLongTermMemory();
      expect(result).not.toBeNull();
      expect(result?.raw).toContain("Fact one");
    });
  });

  describe("writeLongTermMemory", () => {
    it("creates MEMORY.md with supplied content", async () => {
      await manager.writeLongTermMemory("# Memory\n- Fact one\n");
      const content = await fs.readFile(path.join(tmpDir, "MEMORY.md"), "utf-8");
      expect(content).toBe("# Memory\n- Fact one\n");
    });

    it("overwrites existing MEMORY.md", async () => {
      await manager.writeLongTermMemory("old content");
      await manager.writeLongTermMemory("new content");
      const content = await fs.readFile(path.join(tmpDir, "MEMORY.md"), "utf-8");
      expect(content).toBe("new content");
    });
  });

  describe("appendLongTermMemory", () => {
    it("creates MEMORY.md when it does not exist", async () => {
      await manager.appendLongTermMemory("First fact");
      const content = await fs.readFile(path.join(tmpDir, "MEMORY.md"), "utf-8");
      expect(content).toBe("First fact");
    });

    it("appends to existing MEMORY.md with separator", async () => {
      await manager.writeLongTermMemory("Old fact\n");
      await manager.appendLongTermMemory("New fact");
      const content = await fs.readFile(path.join(tmpDir, "MEMORY.md"), "utf-8");
      expect(content).toContain("Old fact");
      expect(content).toContain("New fact");
    });
  });

  // -------------------------------------------------------------------------
  // DREAMS.md
  // -------------------------------------------------------------------------

  describe("appendDreams", () => {
    it("creates DREAMS.md on first call", async () => {
      await manager.appendDreams("## Sweep 1\n\n- Learned something");
      const content = await fs.readFile(path.join(tmpDir, "DREAMS.md"), "utf-8");
      expect(content).toContain("Learned something");
    });

    it("appends subsequent entries with a separator", async () => {
      await manager.appendDreams("Entry 1");
      await manager.appendDreams("Entry 2");
      const content = await fs.readFile(path.join(tmpDir, "DREAMS.md"), "utf-8");
      expect(content).toContain("Entry 1");
      expect(content).toContain("Entry 2");
    });
  });
});
