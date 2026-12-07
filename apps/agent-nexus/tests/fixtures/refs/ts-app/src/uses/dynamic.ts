export async function load(name: string) {
  const fixed = await import("../models/post");
  const picked = await import(`../models/${name}`);
  const old = require("../models/post");
  return [fixed, picked, old];
}
