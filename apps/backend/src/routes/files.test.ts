import { Buffer } from 'node:buffer'
import { posix as path } from 'node:path'

import fastify from 'fastify'
import { describe, expect, it } from 'vitest'

import type { Context } from '@earendil-works/chord/context'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { FileError } from '@earendil-works/pi-durable/env'
import type { BinaryReader, DirReader, FileInfo, Result } from '@earendil-works/pi-durable/env'

import type { FileEnvironment } from '../files/browse.js'
import { SANDBOXED_FILE_CONTENT_SECURITY_POLICY } from '../files/served-file.js'
import { registerErrorHandling } from '../error-handler.js'
import type { DevEnvironment } from '../environments/environment-repository.js'
import { contentDisposition, fileRoutes } from './files.js'

const ENVIRONMENT_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const ROOT = '/home/dev/workspace'
const MiB = 1024 * 1024

/**
 * A project container in memory: the handful of operations the file routes use, so a route is tested without a daemon,
 * a container or Postgres. Paths are canonicalised the way the real environment does it — a symlink resolves to its
 * target — because that is what makes containment testable at all.
 */
interface FakeNode {
  readonly kind: 'file' | 'directory' | 'symlink'
  readonly bytes?: Buffer
  readonly target?: string
  /** A size other than the bytes held, for the caps: a 60 MiB file is not something a test should build. */
  readonly size?: number
}

const file = (text: string, size?: number): FakeNode => ({
  kind: 'file',
  bytes: Buffer.from(text),
  ...(size === undefined ? {} : { size }),
})

const binary = (bytes: readonly number[], size?: number): FakeNode => ({
  kind: 'file',
  bytes: Buffer.from(bytes),
  ...(size === undefined ? {} : { size }),
})

const dir: FakeNode = { kind: 'directory' }

interface FakeTree {
  readonly environment: FileEnvironment
  /** Every path a reader was closed on, so a leak shows up as a missing entry. */
  readonly closed: string[]
  /** Every argv the environment was asked to run, for the git-status assertions. */
  readonly executed: readonly string[][]
}

const treeOf = (nodes: Readonly<Record<string, FakeNode>>): FakeTree => {
  const byPath = new Map<string, FakeNode>(Object.entries(nodes))
  byPath.set(ROOT, dir)
  const closed: string[] = []
  const executed: string[][] = []

  const infoOf = (absolute: string, node: FakeNode): FileInfo => ({
    name: path.basename(absolute),
    path: absolute,
    kind: node.kind,
    size: node.size ?? node.bytes?.byteLength ?? 0,
    mtimeMs: 1_700_000_000_000,
  })

  const missing = (absolute: string): FileError => new FileError('not_found', `${absolute} is missing`)

  const canonical = (input: string): Result<string, FileError> => {
    let current = input.startsWith('/') ? path.normalize(input) : path.resolve(ROOT, input)
    // A symlink resolves to its target, exactly as `realpath` does: that is where a traversal has to be caught.
    for (let hops = 0; hops < 5; hops += 1) {
      const node = byPath.get(current)
      if (node === undefined) return { ok: false, error: missing(current) }
      if (node.kind !== 'symlink' || node.target === undefined) return { ok: true, value: current }
      current = node.target.startsWith('/')
        ? path.normalize(node.target)
        : path.resolve(path.dirname(current), node.target)
    }

    return { ok: false, error: new FileError('invalid', 'too many symlinks') }
  }

  const childrenOf = (absolute: string): FileInfo[] =>
    [...byPath.entries()]
      .filter(([key]) => key !== absolute && path.dirname(key) === absolute)
      .map(([key, node]) => infoOf(key, node))

  const binaryReader = (absolute: string, node: FakeNode): BinaryReader => {
    const bytes = node.bytes ?? Buffer.alloc(0)

    return {
      info: async () => ({ ok: true, value: infoOf(absolute, node) }),
      read: async (offset: number, length: number) => ({
        ok: true,
        value: new Uint8Array(bytes.subarray(offset, Math.min(offset + length, bytes.byteLength))),
      }),
      scanLines: async () => ({ ok: false, error: new FileError('not_supported', 'not used by the browser') }),
      close: async () => {
        closed.push(absolute)
      },
    }
  }

  const environment: FileEnvironment = {
    cwd: ROOT,
    canonicalPath: async (input: string) => canonical(input),
    listDir: async (absolute: string) => {
      if (!byPath.has(absolute)) return { ok: false, error: missing(absolute) }
      return { ok: true, value: childrenOf(absolute) }
    },
    fileInfo: async (absolute: string) => {
      const node = byPath.get(absolute)
      if (node === undefined) return { ok: false, error: missing(absolute) }
      return { ok: true, value: infoOf(absolute, node) }
    },
    openDirReader: async (absolute: string) => {
      const node = byPath.get(absolute)
      if (node === undefined) return { ok: false, error: missing(absolute) }
      if (node.kind !== 'directory') return { ok: false, error: new FileError('not_directory', 'not a directory') }

      const children = childrenOf(absolute)
      let position = 0
      const reader: DirReader = {
        next: async (maxEntries: number) => {
          const page = children.slice(position, position + maxEntries)
          position += page.length
          return { ok: true as const, value: { entries: page, done: position >= children.length } }
        },
        close: async () => {},
      }
      return { ok: true, value: reader }
    },
    openBinaryReader: async (absolute: string, options?: { readonly noFollow?: boolean }) => {
      const node = byPath.get(absolute)
      if (node === undefined) return { ok: false, error: missing(absolute) }
      if (node.kind === 'directory') return { ok: false, error: new FileError('is_directory', 'is a directory') }
      // The final component may not be a link, which is what keeps the browser from reading through the tree.
      if (node.kind === 'symlink' && options?.noFollow === true) {
        return { ok: false, error: new FileError('invalid', 'is a symlink') }
      }
      return { ok: true, value: binaryReader(absolute, node) }
    },
    exec: async (argv: readonly string[], execOptions?: { readonly onOutput?: (text: string, context: Context) => void }) => {
      executed.push([...argv])
      execOptions?.onOutput?.(' M src/app.ts\u0000?? notes.md\u0000', BACKGROUND_CONTEXT)
      return { ok: true as const, value: { exitCode: 0 } }
    },
  }

  return { environment, closed, executed }
}

const environmentOf = (overrides: Partial<DevEnvironment> = {}): DevEnvironment => ({
  id: ENVIRONMENT_ID,
  name: 'Build',
  kind: 'docker-container',
  folder: ROOT,
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: 'container-one',
  sshPort: 22_000,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

interface Answer {
  readonly statusCode: number
  readonly headers: Record<string, unknown>
  readonly body: string
  /** The parsed body, as data: every assertion here is structural, so nothing needs a typed view of the union. */
  readonly json: unknown
}

interface Harness {
  readonly server: ReturnType<typeof fastify>
  get(query: string): Promise<Answer>
  close(): Promise<void>
}

const harnessOf = async (
  tree: FakeTree,
  options: { readonly known?: boolean; readonly env?: boolean } = {},
): Promise<Harness> => {
  const server = fastify()
  registerErrorHandling(server, { exposeDetails: true, sendIndex: undefined })
  await server.register(fileRoutes, {
    agent: {
      environments: { find: async () => (options.known === false ? undefined : environmentOf()) },
      openEnvironment: async () => (options.env === false ? undefined : tree.environment),
    },
  })
  await server.ready()

  return {
    server,
    async get(query) {
      const response = await server.inject({ method: 'GET', url: `/environments/${ENVIRONMENT_ID}/files${query}` })
      const body = response.body

      return {
        statusCode: response.statusCode,
        headers: response.headers,
        body,
        json: ((): unknown => {
          try {
            return JSON.parse(body)
          } catch {
            return undefined
          }
        })(),
      }
    },
    async close() {
      await server.close()
    },
  }
}

describe('file routes', () => {
  it('lists a directory with directories first, relative paths and the root as "."', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/src`]: dir,
      [`${ROOT}/src/app.ts`]: file('export const app = 1\n'),
      [`${ROOT}/README.md`]: file('# Cake\n'),
      [`${ROOT}/notes.txt`]: file('* notes\n'),
    }))
    try {
      const answer = await harness.get('?path=.')

      expect(answer.statusCode).toBe(200)
      expect(answer.json).toMatchObject({
        path: '.',
        done: true,
        entries: [
          { name: 'src', path: 'src', kind: 'directory' },
          { name: 'notes.txt', path: 'notes.txt', kind: 'file', size: 8 },
          { name: 'README.md', path: 'README.md', kind: 'file' },
        ],
      })
    } finally {
      await harness.close()
    }
  })

  it('shows dotfiles only when asked', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/.env`]: file('SECRET=1\n'),
      [`${ROOT}/app.ts`]: file('let a = 1\n'),
    }))
    try {
      expect((await harness.get('?path=.')).json).toMatchObject({ entries: [{ name: 'app.ts' }] })
      expect((await harness.get('?path=.&hidden=true')).json).toMatchObject({
        entries: [{ name: '.env' }, { name: 'app.ts' }],
      })
    } finally {
      await harness.close()
    }
  })

  it('refuses a traversal, however it is spelled', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/inside.txt`]: file('inside\n'),
      '/home/dev/outside.txt': file('outside\n'),
      '/etc/passwd': file('root:x:0:0\n'),
    }))
    try {
      const traversals = [
        '?path=..%2Foutside.txt',
        '?path=%2Fetc%2Fpasswd',
        '?path=%2Fhome%2Fdev%2Fworkspace%2F..%2Foutside.txt',
      ]
      for (const traversal of traversals) {
        const answer = await harness.get(traversal)

        expect(answer.statusCode).toBe(403)
        expect(answer.json).toMatchObject({ error: { code: 'FILE_PATH_OUTSIDE_WORKSPACE' } })
      }
    } finally {
      await harness.close()
    }
  })

  it('answers 404 for a path that does not exist and 400 for a null byte', async () => {
    const harness = await harnessOf(treeOf({}))
    try {
      const missing = await harness.get('?path=nope.txt')
      expect(missing.statusCode).toBe(404)
      expect(missing.json).toMatchObject({ error: { code: 'FILE_NOT_FOUND' } })

      const nul = await harness.get('?path=a%00b')
      expect(nul.statusCode).toBe(400)
      expect(nul.json).toMatchObject({ error: { code: 'FILE_INVALID_PATH' } })
    } finally {
      await harness.close()
    }
  })

  it('lists an in-tree symlink but declines to preview through it', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/src`]: dir,
      [`${ROOT}/src/app.ts`]: file('export {}\n'),
      [`${ROOT}/link.ts`]: { kind: 'symlink', target: `${ROOT}/src/app.ts` },
      [`${ROOT}/escape`]: { kind: 'symlink', target: '/etc/passwd' },
      '/etc/passwd': file('root:x:0:0\n'),
    }))
    try {
      expect((await harness.get('?path=.')).json).toMatchObject({
        entries: [
          { name: 'src', kind: 'directory' },
          { name: 'escape', kind: 'symlink' },
          { name: 'link.ts', kind: 'symlink' },
        ],
      })

      expect((await harness.get('/content?path=link.ts')).json).toMatchObject({ kind: 'symlink', path: 'link.ts' })
      // A link that leaves the tree is not "a link", it is a refusal: the canonical path is outside the project.
      expect((await harness.get('/content?path=escape')).json).toMatchObject({
        error: { code: 'FILE_PATH_OUTSIDE_WORKSPACE' },
      })
    } finally {
      await harness.close()
    }
  })

  it('previews a text file from a line, with the total and whether it stopped early', async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${String(index + 1)}`)
    const harness = await harnessOf(treeOf({ [`${ROOT}/big.log`]: file(`${lines.join('\n')}\n`) }))
    try {
      const answer = await harness.get('/content?path=big.log&startLine=36&maxLines=3')

      expect(answer.statusCode).toBe(200)
      expect(answer.json).toMatchObject({
        kind: 'text',
        path: 'big.log',
        firstLine: 36,
        totalLines: 40,
        truncated: true,
        lines: ['line 36', 'line 37', 'line 38'],
      })
    } finally {
      await harness.close()
    }
  })

  it('classifies by bytes, not by name: a PNG called .txt is an image', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/picture.txt`]: binary([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]),
      [`${ROOT}/archive.bin`]: binary([0x00, 0x01, 0x02, 0x03]),
      [`${ROOT}/doc.pdf`]: binary([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
      [`${ROOT}/diagram.svg`]: file('<svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>'),
    }))
    try {
      expect((await harness.get('/content?path=picture.txt')).json).toMatchObject({ kind: 'image', mediaType: 'image/png' })
      expect((await harness.get('/content?path=archive.bin')).json).toMatchObject({ kind: 'binary' })
      expect((await harness.get('/content?path=doc.pdf')).json).toMatchObject({ kind: 'pdf' })
      expect((await harness.get('/content?path=diagram.svg')).json).toMatchObject({ mediaType: 'image/svg+xml' })
    } finally {
      await harness.close()
    }
  })

  it('refuses to preview a file over the text cap and says how big it is', async () => {
    const harness = await harnessOf(treeOf({ [`${ROOT}/huge.log`]: file('', 3 * MiB) }))
    try {
      expect((await harness.get('/content?path=huge.log')).json).toMatchObject({
        kind: 'too-large',
        size: 3 * MiB,
        limitBytes: 2 * MiB,
      })
    } finally {
      await harness.close()
    }
  })

  it('streams raw bytes inline with the sniffed type, and closes the reader', async () => {
    const tree = treeOf({ [`${ROOT}/notes.txt`]: file('first\nsecond\n') })
    const harness = await harnessOf(tree)
    try {
      const answer = await harness.get('/raw?path=notes.txt')

      expect(answer.statusCode).toBe(200)
      expect(answer.body).toBe('first\nsecond\n')
      expect(answer.headers).toMatchObject({
        'content-type': 'text/plain; charset=utf-8',
        'content-length': '13',
        'content-disposition': 'inline; filename="notes.txt"; filename*=UTF-8\'\'notes.txt',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        // A text file is a document when a browser opens the URL itself, so it answers under the sandbox policy.
        'content-security-policy': SANDBOXED_FILE_CONTENT_SECURITY_POLICY,
      })
      // The route owns the reader: the stream closes what it opened, however the response ended.
      expect(tree.closed).toContain(`${ROOT}/notes.txt`)
    } finally {
      await harness.close()
    }
  })

  it('sandboxes an SVG and downloads a PDF, because no frame can draw one under that policy', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/doc.pdf`]: binary([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
      [`${ROOT}/diagram.svg`]: file('<svg xmlns="http://www.w3.org/2000/svg"><rect /></svg>'),
    }))
    try {
      // An SVG opened by its URL is a document that can run script: the policy is the only thing that stops it.
      const svg = await harness.get('/raw?path=diagram.svg')
      expect(svg.headers).toMatchObject({
        'content-type': 'image/svg+xml',
        'content-disposition': 'inline; filename="diagram.svg"; filename*=UTF-8\'\'diagram.svg',
        'content-security-policy': SANDBOXED_FILE_CONTENT_SECURITY_POLICY,
      })

      const pdf = await harness.get('/raw?path=doc.pdf')
      expect(pdf.headers).toMatchObject({
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="doc.pdf"; filename*=UTF-8\'\'doc.pdf',
        'content-security-policy': SANDBOXED_FILE_CONTENT_SECURITY_POLICY,
      })
    } finally {
      await harness.close()
    }
  })

  it('serves an unknown type as an attachment, so a page in the project cannot run as the app', async () => {
    const harness = await harnessOf(treeOf({
      [`${ROOT}/page.html`]: binary([0x00, 0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e]),
    }))
    try {
      const answer = await harness.get('/raw?path=page.html&download=true')

      expect(answer.headers).toMatchObject({
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="page.html"; filename*=UTF-8\'\'page.html',
      })
    } finally {
      await harness.close()
    }
  })

  it('asks for confirmation before sending a file over the download cap', async () => {
    const harness = await harnessOf(treeOf({ [`${ROOT}/disk.img`]: file('', 60 * MiB) }))
    try {
      const refused = await harness.get('/raw?path=disk.img')

      expect(refused.statusCode).toBe(413)
      expect(refused.json).toMatchObject({ error: { code: 'FILE_TOO_LARGE' } })
      expect(refused.body).toContain('60 MiB')
    } finally {
      await harness.close()
    }
  })

  it('answers 409 for an environment with no container to read', async () => {
    const harness = await harnessOf(treeOf({}), { env: false })
    try {
      const answer = await harness.get('?path=.')

      expect(answer.statusCode).toBe(409)
      expect(answer.json).toMatchObject({ error: { code: 'FILE_NO_ENVIRONMENT' } })
    } finally {
      await harness.close()
    }
  })

  it('answers 404 for an environment that does not exist', async () => {
    const harness = await harnessOf(treeOf({}), { known: false })
    try {
      const answer = await harness.get('?path=.')

      expect(answer.statusCode).toBe(404)
      expect(answer.json).toMatchObject({ error: { code: 'ENVIRONMENT_NOT_FOUND' } })
    } finally {
      await harness.close()
    }
  })

  it('reports git markers per changed path, through the git tool builder', async () => {
    const tree = treeOf({ [`${ROOT}/src`]: dir, [`${ROOT}/src/app.ts`]: file('x\n') })
    const harness = await harnessOf(tree)
    try {
      const answer = await harness.get('/git-status')

      expect(answer.statusCode).toBe(200)
      expect(answer.json).toEqual({ statuses: { 'src/app.ts': 'M', 'notes.md': '?' } })
      expect(tree.executed[0]).toEqual(
        expect.arrayContaining(['git', '--no-pager', 'status', '--porcelain=v1', '-z', '--untracked-files=all']),
      )
    } finally {
      await harness.close()
    }
  })

  it('quotes a name with a space and an emoji in Content-Disposition', () => {
    expect(contentDisposition('my file 📄.txt', false)).toBe(
      'attachment; filename="my file 📄.txt"; filename*=UTF-8\'\'my%20file%20%F0%9F%93%84.txt',
    )
    expect(contentDisposition('a"b.txt', true)).toBe('inline; filename="a_b.txt"; filename*=UTF-8\'\'a%22b.txt')
  })
})
