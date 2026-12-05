import { describe, expect, it } from 'vitest'

import { isMarkdownPath, languageOfClassName, languageOfPath } from './highlight.ts'

describe('languageOfPath', () => {
  it('names a grammar by extension, case-insensitively', () => {
    expect(languageOfPath('src/app.ts')).toBe('typescript')
    expect(languageOfPath('src/app.test.tsx')).toBe('tsx')
    expect(languageOfPath('package.json')).toBe('json')
    expect(languageOfPath('install.sh')).toBe('bash')
    expect(languageOfPath('compose.yaml')).toBe('yaml')
    expect(languageOfPath('compose.yml')).toBe('yaml')
    expect(languageOfPath('Cargo.toml')).toBe('toml')
    expect(languageOfPath('schema.sql')).toBe('sql')
    expect(languageOfPath('main.go')).toBe('go')
    expect(languageOfPath('lib.rs')).toBe('rust')
    expect(languageOfPath('app.py')).toBe('python')
    expect(languageOfPath('index.php')).toBe('php')
    expect(languageOfPath('styles.css')).toBe('css')
    expect(languageOfPath('page.html')).toBe('html')
    expect(languageOfPath('UPPER.TS')).toBe('typescript')
  })

  it('names a grammar by file name when there is no extension', () => {
    expect(languageOfPath('Dockerfile')).toBe('docker')
    expect(languageOfPath('deploy/Dockerfile')).toBe('docker')
    expect(languageOfPath('Makefile')).toBe('make')
    expect(languageOfPath('go.mod')).toBe('go')
  })

  it('leaves an unknown file plain', () => {
    expect(languageOfPath('notes.weird')).toBeNull()
    expect(languageOfPath('LICENSE')).toBeNull()
    expect(languageOfPath('.env')).toBeNull()
  })
})

describe('isMarkdownPath', () => {
  it('recognises the Markdown dialects the viewer renders', () => {
    expect(isMarkdownPath('README.md')).toBe(true)
    expect(isMarkdownPath('docs/page.mdx')).toBe(true)
    expect(isMarkdownPath('notes.markdown')).toBe(true)
    expect(isMarkdownPath('styles.css')).toBe(false)
  })
})

describe('languageOfClassName', () => {
  it('reads the label a fence carries, as an id, an extension or a name', () => {
    expect(languageOfClassName('language-typescript')).toBe('typescript')
    expect(languageOfClassName('language-js')).toBe('javascript')
    expect(languageOfClassName('language-py')).toBe('python')
    expect(languageOfClassName('language-yml')).toBe('yaml')
    expect(languageOfClassName('language-c++')).toBe('cpp')
    expect(languageOfClassName('language-Dockerfile')).toBe('docker')
  })

  it('leaves an inline code span and an unknown label alone', () => {
    expect(languageOfClassName(undefined)).toBeNull()
    expect(languageOfClassName('')).toBeNull()
    expect(languageOfClassName('language-')).toBeNull()
    expect(languageOfClassName('language-nonsense')).toBeNull()
    expect(languageOfClassName('shiki-token')).toBeNull()
  })
})
