/**
 * Loads a Node builtin on first use. Prefer this to `await import()` for lazy
 * loading: a dynamic import boots the ESM loader, which pulls in undici and
 * costs ~20ms per CLI invocation. `process.getBuiltinModule` (Node 20.16+)
 * is synchronous and loader-free; older Node 20 releases fall back to require.
 */
export function loadBuiltin<T>(id: string): T {
  const { getBuiltinModule } = process as NodeJS.Process & {
    getBuiltinModule?: (id: string) => unknown;
  };
  // The CLI is bundled as CommonJS, so require exists on the fallback path.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (getBuiltinModule ? getBuiltinModule(id) : require(id)) as T;
}
