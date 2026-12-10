// A probe that never answers and never exits: src/capacity/probe.ts must give up on it and end it.
setInterval(() => {}, 1 << 30);
