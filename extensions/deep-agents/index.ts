import { definePluginEntry, type OpenClawPluginApi } from "./api.js";
import { MemoryManager } from "./src/memory-manager.js";
import { Dreamer } from "./src/dreamer.js";
import { TaskManager } from "./src/task-manager.js";
import { AgentOrchestrator } from "./src/agent-orchestrator.js";

export default definePluginEntry({
  id: "deep-agents",
  name: "Deep Agents",
  description:
    "Production-ready intelligent agent architecture: MemoryManager, Dreamer, TaskManager, AgentOrchestrator.",

  register(api: OpenClawPluginApi) {
    const pluginCfg = (api.pluginConfig ?? {}) as {
      enabled?: boolean;
      workspaceDir?: string;
      dreamer?: {
        enabled?: boolean;
        cronExpr?: string;
        timezone?: string;
        lookbackDays?: number;
        model?: string;
        timeoutMs?: number;
      };
      orchestrator?: {
        defaultModel?: string;
        timeoutMs?: number;
        maxConcurrentSubagents?: number;
      };
    };

    if (pluginCfg.enabled === false) {
      return;
    }

    const workspaceDir =
      pluginCfg.workspaceDir ??
      api.config?.agents?.defaults?.workspace ??
      process.cwd();

    const memoryManager = new MemoryManager(workspaceDir);
    const taskManager = new TaskManager(workspaceDir);

    const dreamerCfg = pluginCfg.dreamer ?? {};
    const orchestratorCfg = pluginCfg.orchestrator ?? {};

    // Resolve provider/model from the dreamer config or fall back to the
    // agent defaults so callers don't have to repeat model configuration.
    const agentDefaultsModel = api.config?.agents?.defaults?.model;
    const agentDefaultModelStr =
      typeof agentDefaultsModel === "string" ? agentDefaultsModel : agentDefaultsModel?.primary;
    const [defaultProvider, ...modelParts] = (agentDefaultModelStr ?? "").split("/");
    const defaultModel = modelParts.join("/") || undefined;

    const dreamerModelRaw = dreamerCfg.model ?? agentDefaultModelStr;
    const [dreamerProvider, ...dreamerModelParts] = (dreamerModelRaw ?? "").split("/");
    const dreamerModel = dreamerModelParts.join("/") || undefined;

    // Register the dreamer as a cron job if enabled.
    if (dreamerCfg.enabled !== false && dreamerCfg.enabled) {
      const cronExpr = dreamerCfg.cronExpr ?? "0 3 * * *";
      const timezone = dreamerCfg.timezone;

      api.on("gateway:start", (ctx) => {
        const getCron = (ctx as unknown as { getCron?: () => unknown }).getCron;
        if (typeof getCron !== "function") {
          return;
        }
        const cron = getCron() as {
          add?: (job: unknown) => Promise<void>;
        };
        if (typeof cron?.add !== "function") {
          return;
        }

        void cron.add({
          name: "Deep Agents Dreaming Sweep",
          description: "Compact short-term memory logs into long-term MEMORY.md",
          enabled: true,
          schedule: { kind: "cron", expr: cronExpr, ...(timezone ? { tz: timezone } : {}) },
          sessionTarget: "isolated",
          wakeMode: "now",
          payload: { kind: "systemEvent", text: "__deep_agents_dreamer_sweep__" },
          delivery: { mode: "none" },
        });
      });

      // Handle the dreaming system event.
      api.on("before-agent-reply", async (turn) => {
        const body = (turn as unknown as { cleanedBody?: string }).cleanedBody ?? "";
        if (!body.includes("__deep_agents_dreamer_sweep__")) {
          return;
        }

        const dreamer = new Dreamer(
          {
            workspaceDir,
            lookbackDays: dreamerCfg.lookbackDays,
            model: dreamerModel,
            provider: dreamerProvider || undefined,
            timeoutMs: dreamerCfg.timeoutMs,
          },
          {
            memoryManager,
            runEmbeddedPiAgent: api.runtime.agent.runEmbeddedPiAgent,
            agentConfig: api.config,
          },
        );

        try {
          const result = await dreamer.sweep();
          api.logger.info(
            `[deep-agents] Dreaming sweep complete: ${result.logsProcessed} logs, memoryUpdated=${result.memoryUpdated}`,
          );
          if (result.warnings.length > 0) {
            api.logger.warn(
              `[deep-agents] Dreaming warnings: ${result.warnings.join("; ")}`,
            );
          }
        } catch (err) {
          api.logger.error(
            `[deep-agents] Dreaming sweep failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
    }

    // Expose the orchestrator, memory manager, and task manager via a command
    // so other plugins / tools can invoke them programmatically.
    api.registerCommand({
      name: "deep-agents:status",
      description: "Show deep-agents plan and memory status",
      hidden: false,
      async handler(_args, _context) {
        const [planSummary, shortTermDates, longTermMem] = await Promise.all([
          taskManager.getSummary(),
          memoryManager.listShortTermDates(),
          memoryManager.readLongTermMemory(),
        ]);
        const lines = [
          `**Deep Agents Status**`,
          `Plan: ${planSummary}`,
          `Short-term logs: ${shortTermDates.length > 0 ? shortTermDates.join(", ") : "none"}`,
          `Long-term memory: ${longTermMem ? `${longTermMem.raw.length} chars` : "none"}`,
        ];
        return { text: lines.join("\n") };
      },
    });

    // Store managers as plugin-level exports so other plugins can import them.
    (api as unknown as Record<string, unknown>)["deepAgentsMemoryManager"] = memoryManager;
    (api as unknown as Record<string, unknown>)["deepAgentsTaskManager"] = taskManager;
    (api as unknown as Record<string, unknown>)["deepAgentsOrchestratorFactory"] = () =>
      new AgentOrchestrator(
        {
          workspaceDir,
          defaultModel: orchestratorCfg.defaultModel ?? (defaultModel || agentDefaultModelStr),
          defaultProvider: defaultProvider || undefined,
          defaultTimeoutMs: orchestratorCfg.timeoutMs,
          maxConcurrentSubagents: orchestratorCfg.maxConcurrentSubagents,
          agentConfig: api.config,
        },
        {
          memoryManager,
          taskManager,
          runEmbeddedPiAgent: api.runtime.agent.runEmbeddedPiAgent,
        },
      );
  },
});
