/** What a browser may do with a file it was handed. `inline` draws it, `attachment` saves it; nothing else differs. */
export type FileDisposition = 'inline' | 'attachment'

/**
 * What a served file may do, and the reason it is not the page policy.
 *
 * The bytes of an artifact or a workspace file come back from this app's own origin, so a document among them — an
 * `.html` an agent wrote, an `.svg` in a repository — would otherwise run as Cake: same origin, the session cookie
 * included. `sandbox` with no `allow-scripts` and no `allow-same-origin` puts the response in an opaque origin with every
 * capability switched off, so a script in the file cannot run even if a type says it could. `default-src 'none'` refuses
 * what a document would otherwise load; `img-src` and `media-src` keep a picture or a clip readable when a browser draws
 * one as a document, and `style-src 'unsafe-inline'` keeps a text file that is rendered as one styled.
 */
export const SANDBOXED_FILE_CONTENT_SECURITY_POLICY = [
  'sandbox',
  "default-src 'none'",
  "img-src 'self' data:",
  "media-src 'self'",
  "style-src 'unsafe-inline'",
].join('; ')

/**
 * A PDF is a download rather than a preview. Under `sandbox` a browser may draw it with the viewer's own script, which
 * the policy refuses, so an inline PDF is a blank tab in some browsers and a rendered page in others; a file that always
 * arrives instead is the one behaviour worth having. Everything else keeps its type and is drawn inline.
 */
export const servedFileDisposition = (mimeType: string): FileDisposition =>
  mimeType === 'application/pdf' ? 'attachment' : 'inline'

/**
 * The header for that disposition. The ASCII form is a fallback for clients that ignore the encoded one, so both are
 * present and the plain form may carry neither a quote nor a non-ASCII character.
 */
export const servedFileContentDisposition = (name: string, mimeType: string): string => {
  const fallback = name.replace(/[^A-Za-z0-9._-]/g, '_')
  const encoded = encodeURIComponent(name)

  return `${servedFileDisposition(mimeType)}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}
