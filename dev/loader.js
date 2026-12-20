// Reload relative dependencies together, leaving builtins and npm packages cached.
export async function resolve(specifier, context, next) {
  const result = await next(specifier, context);
  if (!specifier.startsWith('.') || !context.parentURL || !result.url.startsWith('file:')) return result;
  const version = new URL(context.parentURL).searchParams.get('hypercanvasDev');
  if (!version) return result;
  const url = new URL(result.url);
  url.searchParams.set('hypercanvasDev', version);
  return { ...result, url: url.href };
}
