// Engine registry: the orchestrator discovers sport engines here.
import { footballEngine, plannedEngines, type EngineDescriptor } from "./football/engine.ts";

const registry = new Map<string, EngineDescriptor>();
registry.set(footballEngine.id, footballEngine);

export function getEngine(id: string): EngineDescriptor | null {
  return registry.get(id) ?? null;
}

export function listEngines(): EngineDescriptor[] {
  return [...registry.values()];
}

export function listPlanned() {
  return plannedEngines;
}
