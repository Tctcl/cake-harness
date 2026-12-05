/**
 * Syntax highlighting, loaded on demand.
 *
 * Shiki is the highlighter the chat's Markdown renderer is built around, so a reply's code fences and the files tab
 * share one theme and one set of grammars. Nothing here sits in the main bundle: the core, the engine, both themes and
 * every grammar are dynamic imports, so a session that never opens a code file downloads none of it.
 *
 * The JavaScript regex engine is used rather than the WASM one: no asset to fetch, so the same code works in a browser
 * and under jsdom in a test, and a text preview is at most the backend's 2000 lines anyway.
 */
import type { HighlighterCore, LanguageInput, ThemedToken, ThemeInput } from 'shiki/core'

/** One coloured run of a line. `fontStyle` is Shiki's bit field: 1 italic, 2 bold, 4 underline. */
export type CodeToken = {
  readonly content: string
  readonly color: string | undefined
  readonly fontStyle: number
}

/** A line of code as the tokens that paint it. */
export type CodeLine = readonly CodeToken[]

/** The palette the app asks for. Both themes load with the core, so switching mode never waits for a download. */
export type CodeTheme = 'light' | 'dark'

const THEMES = {
  light: () => import('shiki/themes/github-light-default.mjs'),
  dark: () => import('shiki/themes/github-dark-default.mjs'),
} satisfies Record<CodeTheme, ThemeInput>

/** Shiki names a theme by the id inside the module, not by the key the app uses for it. */
const THEME_NAMES = {
  light: 'github-light-default',
  dark: 'github-dark-default',
} as const satisfies Record<CodeTheme, string>

/**
 * Every grammar the viewer can load, by Shiki's own id. Each one is its own chunk; adding a language costs one entry
 * and one file nobody downloads until that language is opened.
 */
const LANGUAGES = {
  bash: () => import('shiki/langs/bash.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  clojure: () => import('shiki/langs/clojure.mjs'),
  cmake: () => import('shiki/langs/cmake.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  elixir: () => import('shiki/langs/elixir.mjs'),
  erlang: () => import('shiki/langs/erlang.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  groovy: () => import('shiki/langs/groovy.mjs'),
  haskell: () => import('shiki/langs/haskell.mjs'),
  hcl: () => import('shiki/langs/hcl.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  json5: () => import('shiki/langs/json5.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  jsonl: () => import('shiki/langs/jsonl.mjs'),
  julia: () => import('shiki/langs/julia.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  latex: () => import('shiki/langs/latex.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  make: () => import('shiki/langs/make.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  nix: () => import('shiki/langs/nix.mjs'),
  'objective-c': () => import('shiki/langs/objective-c.mjs'),
  ocaml: () => import('shiki/langs/ocaml.mjs'),
  perl: () => import('shiki/langs/perl.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  proto: () => import('shiki/langs/proto.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  r: () => import('shiki/langs/r.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  sass: () => import('shiki/langs/sass.mjs'),
  scala: () => import('shiki/langs/scala.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  solidity: () => import('shiki/langs/solidity.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  terraform: () => import('shiki/langs/terraform.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  zig: () => import('shiki/langs/zig.mjs'),
} satisfies Record<string, LanguageInput>

export type LanguageId = keyof typeof LANGUAGES

/** A file name with no extension of its own, matched whole and case-insensitively. */
const BY_NAME: Readonly<Record<string, LanguageId>> = {
  '.gitignore': 'ini',
  '.npmrc': 'ini',
  'brewfile': 'ruby',
  'cmakelists.txt': 'cmake',
  'containerfile': 'docker',
  'dockerfile': 'docker',
  'gemfile': 'ruby',
  'go.mod': 'go',
  'go.sum': 'go',
  'justfile': 'make',
  'makefile': 'make',
  'procfile': 'bash',
  'rakefile': 'ruby',
  'docker-compose.yml': 'yaml',
}

/** The extension after the last dot, matched case-insensitively. */
const BY_EXTENSION: Readonly<Record<string, LanguageId>> = {
  astro: 'html',
  bash: 'bash',
  c: 'c',
  cc: 'cpp',
  cfg: 'ini',
  cjs: 'javascript',
  clj: 'clojure',
  cljs: 'clojure',
  cmake: 'cmake',
  conf: 'ini',
  cpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  cts: 'typescript',
  cxx: 'cpp',
  dart: 'dart',
  diff: 'diff',
  env: 'ini',
  erb: 'html',
  erl: 'erlang',
  ex: 'elixir',
  exs: 'elixir',
  go: 'go',
  gql: 'graphql',
  graphql: 'graphql',
  groovy: 'groovy',
  h: 'c',
  hcl: 'hcl',
  hpp: 'cpp',
  hs: 'haskell',
  htm: 'html',
  html: 'html',
  ini: 'ini',
  java: 'java',
  js: 'javascript',
  json: 'json',
  json5: 'json5',
  jsonc: 'jsonc',
  jsonl: 'jsonl',
  jsx: 'javascript',
  jl: 'julia',
  kt: 'kotlin',
  kts: 'kotlin',
  less: 'less',
  lua: 'lua',
  m: 'objective-c',
  md: 'markdown',
  mdc: 'markdown',
  mdx: 'markdown',
  mjs: 'javascript',
  mk: 'make',
  ml: 'ocaml',
  mm: 'objective-c',
  mts: 'typescript',
  nginx: 'nginx',
  nix: 'nix',
  patch: 'diff',
  php: 'php',
  pl: 'perl',
  proto: 'proto',
  ps1: 'powershell',
  py: 'python',
  r: 'r',
  rb: 'ruby',
  rs: 'rust',
  sass: 'sass',
  scala: 'scala',
  scss: 'scss',
  sh: 'bash',
  sol: 'solidity',
  sql: 'sql',
  svelte: 'svelte',
  svg: 'xml',
  swift: 'swift',
  tf: 'terraform',
  tfvars: 'terraform',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'tsx',
  tex: 'latex',
  vb: 'csharp',
  vue: 'vue',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  zig: 'zig',
  zsh: 'bash',
}

/** The Markdown dialects the viewer renders instead of showing as source. */
const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'mdx', 'markdown', 'mdc'])

const nameOf = (path: string): string => {
  const slash = path.lastIndexOf('/')

  return slash === -1 ? path : path.slice(slash + 1)
}

const extensionOf = (path: string): string => {
  const name = nameOf(path)
  const dot = name.lastIndexOf('.')

  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/**
 * Which grammar paints a path, decided by the name first (a `Dockerfile` has no extension) and then by the extension.
 * `null` is "no grammar, show it as plain text", which is what an unknown file gets.
 */
export const languageOfPath = (path: string): LanguageId | null => {
  const name = nameOf(path).toLowerCase()
  const byName = BY_NAME[name]
  if (byName !== undefined) return byName

  return BY_EXTENSION[extensionOf(path)] ?? null
}

/** Whether a path should open as a rendered preview rather than as source. */
export const isMarkdownPath = (path: string): boolean => MARKDOWN_EXTENSIONS.has(extensionOf(path))

/** Fence labels that are neither a grammar id nor an extension: `c++` and `c#` are still how people write them. */
const FENCE_ALIASES: Readonly<Record<string, LanguageId>> = {
  'c#': 'csharp',
  'c++': 'cpp',
  'golang': 'go',
}

const isLanguageId = (id: string): id is LanguageId => Object.hasOwn(LANGUAGES, id)

/**
 * The language of a fenced code block, from the `language-<label>` class Markdown gives it. A fence is labelled with a
 * grammar id, an extension (`js`, `py`, `yml`) or a file name (`Dockerfile`), so all three are recognised; an unknown
 * label stays plain text, exactly as it was before there was a highlighter.
 */
export const languageOfClassName = (className: string | undefined): LanguageId | null => {
  const match = className === undefined ? null : /\blanguage-([\w#+.-]+)/.exec(className)
  const label = match?.[1]?.toLowerCase()
  if (label === undefined) return null
  if (isLanguageId(label)) return label

  return FENCE_ALIASES[label] ?? BY_EXTENSION[label] ?? BY_NAME[label] ?? null
}

let core: Promise<HighlighterCore> | null = null

/**
 * The one highlighter, made once. Themes load with it; grammars load one at a time as files ask for them. The promise
 * is kept even when it rejects, so a chunk that failed to arrive is not re-requested on every render of every file.
 */
const highlighter = async (): Promise<HighlighterCore> => {
  core ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ])

    return createHighlighterCore({
      themes: [THEMES.light, THEMES.dark],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    })
  })()

  return core
}

/** Grammar ids already handed to Shiki, so a second file of the same language does not ask for it again. */
const loaded: Set<string> = new Set()

const withLanguage = async (language: LanguageId): Promise<HighlighterCore> => {
  const instance = await highlighter()
  if (!loaded.has(language)) {
    await instance.loadLanguage(LANGUAGES[language])
    loaded.add(language)
  }

  return instance
}

const toTokens = (tokens: ThemedToken[]): CodeLine =>
  tokens.map(({ content, color, fontStyle }) => ({ content, color, fontStyle: fontStyle ?? 0 }))

/**
 * A file's lines as tokens, or `null` when the grammar could not be loaded — a highlight that fails is a plain-text
 * preview, never an empty pane, so the caller keeps the text it already has.
 */
export const highlightCode = async (
  code: string,
  language: LanguageId,
  theme: CodeTheme,
): Promise<readonly CodeLine[] | null> => {
  try {
    const instance = await withLanguage(language)

    return instance.codeToTokens(code, { lang: language, theme: THEME_NAMES[theme] }).tokens.map(toTokens)
  } catch {
    // A grammar that fails to load (a flaky chunk, a language Shiki dropped) leaves the text unhighlighted; the file is
    // still readable, and the next file may load fine.
    return null
  }
}
