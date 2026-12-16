// The package entry: the small modules both products share (roadmap
// road-to-one-platform-repo.md, step 6.3). The products import the modules
// directly through their vendored copy; this entry is for the package's own use.
// plain-dir and plain-read both name a `removeConfined`, so they come as namespaces.
export * from './cache-words.ts';
export * from './keep-unknown.ts';
export * from './lock-wait.ts';
export * from './notify.ts';
export * from './release-notes.ts';
export * as plainDir from './plain-dir.ts';
export * as plainRead from './plain-read.ts';
