// Points '@forge/api' at the fake below, for local tests only.
export async function resolve(specifier, context, next) {
  if (specifier === '@forge/api') return { url: new URL('./fake-forge-api.mjs', import.meta.url).href, shortCircuit: true }
  return next(specifier, context)
}
