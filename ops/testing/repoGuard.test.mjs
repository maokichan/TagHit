/* @test-asset
{"id":"ops.repo-guard-tests","kind":"governance","target":["ops/scripts/repoGuard.mjs"],"proves":"全量 8 类合成凭据均被拦截且不回显于 stdout/stderr/--report，合法占位符与正常文档/绝对路径语义保持不变","excludes":"不扫描二进制文件或真实用户凭据，不验证运行时凭据有效性","lifecycle":"permanent","trigger":"commit","runner":"governance-unit","review":"repoGuard 凭据模式、扩展名集合或脱敏规则变化时","exit":"被保留同等凭据脱敏与正反例验证能力的测试替代时"}
*/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function runRepoGuard(cwd, extraArgs = []) {
  try {
    const stdout = execFileSync(process.execPath, [resolve(cwd, 'ops/scripts/repoGuard.mjs'), ...extraArgs], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, stdout, stderr: '' }
  } catch (err) {
    return {
      code: err.status ?? 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    }
  }
}

test('repoGuard 拦截全部 8 类合成凭据且 stdout/stderr/--report 均不回显原文，合法占位符与正常文档通过', () => {
  const parent = resolve(ROOT, 'build/tmp-testing')
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(resolve(parent, 'repo-guard-redaction-'))
  try {
    const runGit = (...args) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    runGit('init', '-q')
    runGit('config', 'user.email', 'test@example.com')
    runGit('config', 'user.name', 'Test')

    mkdirSync(resolve(dir, 'ops/scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'src'), { recursive: true })
    mkdirSync(resolve(dir, 'docs'), { recursive: true })
    copyFileSync(resolve(ROOT, 'ops/scripts/repoGuard.mjs'), resolve(dir, 'ops/scripts/repoGuard.mjs'))
    writeFileSync(resolve(dir, 'ops/exemptions.json'), '{"exemptions":[]}\n')

    // 全合成凭据样本（运行期拼接以免自检误报），覆盖 repoGuard KEY_PATTERNS 全部 8 条规则
    const syntheticCases = [
      {
        name: 'OpenAI 风格密钥',
        file: 'src/k-openai.mjs',
        secret: ['sk', 'syntheticOpenAiToken12345678'].join('-'),
        line: (s) => `export const openai = "${s}"\n`,
      },
      {
        name: 'AWS AccessKey',
        file: 'src/k-aws.ts',
        secret: ['AKIA', 'SYNTHETIC1234567'].join(''),
        line: (s) => `export const aws = "${s}"\n`,
      },
      {
        name: 'GitHub token',
        file: 'src/k-gh.ts',
        secret: ['ghp', 'SyntheticGitHubTokenValue12345678901'].join('_'),
        line: (s) => `export const gh = "${s}"\n`,
      },
      {
        name: 'Slack token',
        file: 'src/k-slack.ts',
        secret: ['xoxb', '123456', 'syntheticSlackToken'].join('-'),
        line: (s) => `export const slack = "${s}"\n`,
      },
      {
        name: 'Google API key',
        file: 'src/k-google.ts',
        secret: ['AIza', 'SyntheticGoogleApiKeyValue123456789'].join(''),
        line: (s) => `export const google = "${s}"\n`,
      },
      {
        name: '私钥块',
        file: 'docs/k-pem.md',
        secret: ['-----BEGIN', 'SYNTHETIC', 'PRIVATE KEY-----'].join(' '),
        line: (s) => `${s}\n`,
      },
      {
        name: '疑似密钥字面量赋值',
        file: 'src/k-assign.ts',
        secret: ['syntheticSecret', 'Value987654'].join(''),
        line: (s) => `const api_key = "${s}"\n`,
      },
      {
        name: 'Bearer 凭据',
        file: 'docs/k-bearer.txt',
        secret: ['Bearer', 'synthetic_bearer_credential_123456'].join(' '),
        line: (s) => `Authorization: ${s}\n`,
      },
    ]

    for (const c of syntheticCases) {
      writeFileSync(resolve(dir, c.file), c.line(c.secret))
    }
    runGit('add', '.')

    const gateRes = runRepoGuard(dir)
    const reportRes = runRepoGuard(dir, ['--report'])
    assert.equal(gateRes.code, 1, '门控必须拒绝含合成凭据的仓库')
    assert.equal(reportRes.code, 0, '--report 永不阻断')

    for (const c of syntheticCases) {
      assert(gateRes.stderr.includes(c.name), `stderr 应标出类别：${c.name}`)
      assert(reportRes.stdout.includes(c.name), `--report 应标出类别：${c.name}`)
      assert(!gateRes.stdout.includes(c.secret), `stdout 不得回显 ${c.name} 原文`)
      assert(!gateRes.stderr.includes(c.secret), `stderr 不得回显 ${c.name} 原文`)
      assert(!reportRes.stdout.includes(c.secret), `--report 不得回显 ${c.name} 原文`)
      assert(!reportRes.stderr.includes(c.secret), `--report stderr 不得回显 ${c.name} 原文`)
    }

    // 清掉合成凭据，验证正常文本与合法 <占位符>（不误报），同时验证文档绝对路径仍被正常拦截
    for (const c of syntheticCases) {
      writeFileSync(resolve(dir, c.file), '// clean placeholder\n')
    }
    writeFileSync(resolve(dir, 'src/ok.ts'), 'export const api_key = "<set-at-runtime>"\n')
    writeFileSync(resolve(dir, 'docs/clean.md'), '# Clean Doc\n\npath: <warehouse-root>/docs/clean.md\n')
    runGit('add', '.')
    const cleanGate = runRepoGuard(dir)
    assert.equal(cleanGate.code, 0, `合法占位符与正常文档应通过，实际 stderr=${cleanGate.stderr}`)

    writeFileSync(resolve(dir, 'docs/bad-path.md'), 'path: C:/local/secret/path\n')
    runGit('add', 'docs/bad-path.md')
    const absGate = runRepoGuard(dir)
    assert.equal(absGate.code, 1)
    assert(absGate.stderr.includes('Windows 盘符绝对路径'))

    // 同一行既含绝对路径又含合成凭据时，即使路径规则先命中也绝不回显凭据
    const mixedSecret = ['sk', 'syntheticMixedLineSecret999999'].join('-')
    writeFileSync(resolve(dir, 'docs/mixed.md'), `path: C:/local/dir token=${mixedSecret}\n`)
    runGit('add', 'docs/mixed.md')
    const mixedGate = runRepoGuard(dir)
    assert.equal(mixedGate.code, 1)
    assert(!mixedGate.stderr.includes(mixedSecret))
    assert(!mixedGate.stdout.includes(mixedSecret))
  } finally {
    if (!dir.startsWith(`${parent}${sep}`)) throw new Error('拒绝清理夹具之外的路径')
    rmSync(dir, { recursive: true, force: true })
  }
})
