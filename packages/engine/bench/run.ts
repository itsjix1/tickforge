import { cpus } from 'node:os';
import { MatchingEngine, type Command } from '../src/index.ts';
import { createScenarios, type Scenario } from './workload.ts';

const WARMUP_RUNS = 3;
const MEASURED_RUNS = 7;

/** Accumulates results so the measured work cannot be optimised away. */
let eventCount = 0;

function prepare(scenario: Scenario): MatchingEngine {
  const engine = new MatchingEngine();
  for (const command of scenario.setup) {
    engine.submit(command);
  }
  return engine;
}

/** Seconds taken to apply every command, timed as one block. */
function measureThroughput(scenario: Scenario): number {
  const engine = prepare(scenario);
  const start = process.hrtime.bigint();
  for (const command of scenario.commands) {
    eventCount += engine.submit(command).length;
  }
  return Number(process.hrtime.bigint() - start) / 1e9;
}

/** Records one duration in nanoseconds for each command. */
function measureLatency(scenario: Scenario, samples: Float64Array): void {
  const engine = prepare(scenario);
  scenario.commands.forEach((command: Command, index) => {
    const start = process.hrtime.bigint();
    const events = engine.submit(command);
    samples[index] = Number(process.hrtime.bigint() - start);
    eventCount += events.length;
  });
}

function percentile(sorted: Float64Array, ratio: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)] ?? Number.NaN;
}

/** Describes the clock, whose cost and step size affect every latency sample. */
function describeClock(): string {
  const samples = new Float64Array(200_000);
  const begin = process.hrtime.bigint();
  for (let i = 0; i < samples.length; i += 1) {
    const start = process.hrtime.bigint();
    samples[i] = Number(process.hrtime.bigint() - start);
  }
  const mean = Number(process.hrtime.bigint() - begin) / (2 * samples.length);
  const step = samples.filter((sample) => sample > 0).sort().at(0) ?? 0;
  return `Clock: ${format(step)} ns smallest step, about ${format(mean)} ns per reading`;
}

const format = (value: number) => Math.round(value).toLocaleString('en-US');

function report(scenario: Scenario): void {
  const total = scenario.commands.length;
  const orders = scenario.commands.filter((command) => command.type !== 'cancel').length;

  for (let i = 0; i < WARMUP_RUNS; i += 1) {
    measureThroughput(scenario);
  }
  const seconds = Float64Array.from({ length: MEASURED_RUNS }, () =>
    measureThroughput(scenario),
  ).sort();
  const median = percentile(seconds, 0.5);
  const slowest = seconds.at(-1) ?? Number.NaN;
  const fastest = seconds.at(0) ?? Number.NaN;

  const samples = new Float64Array(total * MEASURED_RUNS);
  measureLatency(scenario, new Float64Array(total));
  for (let i = 0; i < MEASURED_RUNS; i += 1) {
    measureLatency(scenario, samples.subarray(i * total, (i + 1) * total));
  }
  samples.sort();

  console.log(`\n${scenario.name}: ${scenario.description}`);
  console.log(`  commands per run   ${format(total)} (${format(orders)} orders, rest cancels)`);
  console.log(
    `  commands/second    ${format(total / median)} median` +
      ` (range ${format(total / slowest)} to ${format(total / fastest)})`,
  );
  console.log(`  orders/second      ${format(orders / median)} median, cancels not counted`);
  console.log(`  latency p50        ${format(percentile(samples, 0.5))} ns`);
  console.log(`  latency p99        ${format(percentile(samples, 0.99))} ns`);
}

console.log(`Node ${process.version}, ${process.platform} ${process.arch}`);
console.log(cpus()[0]?.model.trim() ?? 'unknown CPU');
console.log(describeClock());
for (const scenario of createScenarios()) {
  report(scenario);
}
console.log(`\n${format(eventCount)} events produced`);
