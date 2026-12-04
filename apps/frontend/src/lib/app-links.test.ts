import { describe, expect, it } from 'vitest'

import { absoluteWorkspacePath, parseAppLink } from './app-links.ts'

describe('parseAppLink', () => {
  it('reads a relative path as a workspace file, with an optional line or range', () => {
    expect(parseAppLink('src/app.ts')).toEqual({ kind: 'file', path: 'src/app.ts', line: undefined, endLine: undefined })
    expect(parseAppLink('./src/app.ts#L10')).toEqual({ kind: 'file', path: 'src/app.ts', line: 10, endLine: undefined })
    expect(parseAppLink('/install.sh#L1-L20')).toEqual({ kind: 'file', path: 'install.sh', line: 1, endLine: 20 })
    expect(parseAppLink('src/app.ts#l7')).toEqual({ kind: 'file', path: 'src/app.ts', line: 7, endLine: undefined })
  })

  it('decodes a name that was escaped, and is not fooled by an anchor that is not a line', () => {
    expect(parseAppLink('docs/my%20file.md')).toMatchObject({ kind: 'file', path: 'docs/my file.md' })
    expect(parseAppLink('docs/guide.md#Installation')).toMatchObject({
      kind: 'file',
      path: 'docs/guide.md',
      line: undefined,
    })
  })

  it('accepts the cake:// form for the targets that have no readable name', () => {
    expect(parseAppLink('cake://todo/12')).toEqual({ kind: 'todo', id: '12' })
    expect(parseAppLink('cake://tool/8f2a1b')).toEqual({ kind: 'tool', id: '8f2a1b' })
    expect(parseAppLink('cake://file/src/app.ts#L4')).toEqual({
      kind: 'file',
      path: 'src/app.ts',
      line: 4,
      endLine: undefined,
    })
  })

  it('leaves every other link to the browser', () => {
    for (const href of [
      'https://example.com/a.ts',
      'mailto:someone@example.com',
      '//example.com/a.ts',
      '#heading',
      '?query=1',
      '',
      '   ',
      'cake://snapshot/3',
      'cake://todo/1/2',
      'data:text/plain,hi',
    ]) {
      expect(parseAppLink(href)).toBeNull()
    }
  })

  it('refuses a path that climbs out of the workspace', () => {
    expect(parseAppLink('../secrets/.env')).toBeNull()
    expect(parseAppLink('src/../../etc/passwd')).toBeNull()
  })

  it('names the absolute container path for a copy', () => {
    expect(absoluteWorkspacePath('src/app.ts')).toBe('/home/dev/workspace/src/app.ts')
    expect(absoluteWorkspacePath('.')).toBe('/home/dev/workspace')
    expect(absoluteWorkspacePath('./README.md')).toBe('/home/dev/workspace/README.md')
  })

  it('names the copy under the environment folder it is given, not the default one', () => {
    expect(absoluteWorkspacePath('src/app.ts', '/srv/work')).toBe('/srv/work/src/app.ts')
    expect(absoluteWorkspacePath('.', '/srv/work')).toBe('/srv/work')
    expect(absoluteWorkspacePath('README.md', '/srv/work/')).toBe('/srv/work/README.md')
    expect(absoluteWorkspacePath('etc/hosts', '/')).toBe('/etc/hosts')
  })
})
