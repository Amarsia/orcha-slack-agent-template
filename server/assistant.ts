import type { AgentRuntime } from "orchajs";

let registry: Promise<typeof import("@/orcha")> | undefined;

export async function getAssistant(): Promise<AgentRuntime> {
  const { orcha } = await (registry ??= import("@/orcha"));
  const assistant = orcha.assistant as AgentRuntime | undefined;
  if (!assistant) throw new Error("The assistant agent is not registered.");
  return assistant;
}

export async function closeAssistant() {
  if (!registry) return;
  const { orcha } = await registry;
  await orcha.close();
}

export function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  return output == null ? "" : (JSON.stringify(output, null, 2) ?? "");
}

export function sessionName(content: string): string {
  const title = content.replace(/\s+/g, " ").trim();
  return title.length > 52 ? `${title.slice(0, 49).trimEnd()}…` : title;
}

export function createWorkQueue() {
  const pending = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, work: () => Promise<T>): Promise<T> {
      const current = (pending.get(key) ?? Promise.resolve()).then(work, work);
      pending.set(key, current);
      const release = () => {
        if (pending.get(key) === current) pending.delete(key);
      };
      void current.then(release, release);
      return current;
    },
    async drain() {
      await Promise.allSettled(pending.values());
    },
  };
}
