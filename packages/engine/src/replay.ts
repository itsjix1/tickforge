import { MatchingEngine } from './matching-engine.ts';
import type { Command, EngineEvent } from './types.ts';

export interface ReplayResult {
  readonly engine: MatchingEngine;
  readonly events: readonly EngineEvent[];
}

/** Rebuilds an engine and its full event stream from a command log. */
export function replay(commands: Iterable<Command>): ReplayResult {
  const engine = new MatchingEngine();
  const events: EngineEvent[] = [];
  for (const command of commands) {
    for (const event of engine.submit(command)) {
      events.push(event);
    }
  }
  return { engine, events };
}
