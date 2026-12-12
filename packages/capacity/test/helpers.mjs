// A whole sample and a whole verdict record: every field present, because a
// reader treats anything less as no record at all.
const GiB = 2 ** 30;

export const sample = (over = {}) => ({
  sampledAt: 1_800_000_000_000 - 1000,
  host: "linux",
  memory: { availableBytes: 8 * GiB, totalBytes: 16 * GiB, source: "meminfo" },
  cgroup: null,
  psi: { memorySome10: 0, cpuSome10: 0, source: "host" },
  macPressure: null,
  load: { avg1: 1, cores: 8, perCore: 0.125 },
  cpu: "known",
  ...over,
});

export const record = (over = {}) => ({
  version: 1,
  verdict: "hold",
  reason: "memory-low",
  sampledAt: 1_800_000_000_000 - 1000,
  tier: "batch",
  writer: { pid: 1, product: "agent-nexus" },
  hold: true,
  wouldHold: true,
  sample: sample(),
  candidates: { r10: "go", r15: "hold", r20: "hold" },
  active: "r15",
  ...over,
});
