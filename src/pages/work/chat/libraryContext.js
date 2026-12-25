const LIBRARY_CONTEXT = /<session-library-context>([\s\S]*?)<\/session-library-context>\s*/g;

/**
 * A prompt from the Sessions page starts with the context that Claude got, in <session-library-context>. Returns
 * { context, text }: the context without its tags ('' without one) and what the user wrote.
 */
export function splitLibraryContext(text) {
  const contexts = [];
  const rest = text.replace(LIBRARY_CONTEXT, (whole, inside) => {
    contexts.push(inside.trim());
    return '';
  });
  return { context: contexts.join('\n\n'), text: contexts.length ? rest.trim() : text };
}
