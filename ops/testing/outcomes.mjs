/**
 * 结果判定器：把 Vitest、Node TAP、TagHit 脚本结构化协议与普通退出码收口为统一状态。
 * 区分 passed / completed / diagnostic-complete / failed / environment-error / interrupted。
 */
const SCRIPT_STATUSES = new Set(['passed', 'completed', 'failed', 'skipped', 'error'])

function parseTagHitScriptRecords(text) {
  const records = []
  const malformed = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const value = JSON.parse(trimmed)
      if (value && value.taghitTest === 1) {
        if (SCRIPT_STATUSES.has(value.status)) records.push(value)
        else malformed.push(trimmed)
      }
    } catch {
      // 忽略普通日志行
    }
  }
  return { records, malformed }
}

export function assess(runner, execution, report, reportError = null) {
  const base = {
    tests: null,
    skipped: 0,
    rawExitCode: execution.code ?? null,
    detail: '',
  }

  if (execution.cancelledSignal) {
    return {
      ...base,
      cancelled: true,
      signal: execution.cancelledSignal,
      ...(execution.cleanupError ? { cleanupError: execution.cleanupError } : {}),
      status: 'interrupted',
      detail: execution.error || `收到取消信号 ${execution.cancelledSignal}，已中止执行`,
    }
  }

  if (execution.cleanupError) {
    return {
      ...base,
      cleanupError: execution.cleanupError,
      status: 'environment-error',
      detail: `进程收尾失败：${execution.cleanupError}`,
    }
  }

  if (execution.error || execution.timedOut || execution.code === null) {
    return {
      ...base,
      ...(execution.timedOut ? { timedOut: true } : {}),
      status: 'environment-error',
      detail: execution.error || (execution.timedOut ? '执行超时' : '进程未给出退出码'),
    }
  }

  const protocol = runner.protocol ?? 'exit'
  const outcome = runner.outcome ?? 'assertion'
  const text = `${execution.stdout ?? ''}\n${execution.stderr ?? ''}`

  if (protocol === 'vitest') {
    const failedCount =
      report && Number.isInteger(report.numFailedTests) && report.numFailedTests >= 0 ? report.numFailedTests : null
    const hasSuiteFailure =
      Array.isArray(report?.testResults) && report.testResults.some((entry) => entry?.status === 'failed')
    const explicitFailure =
      Boolean(report && typeof report === 'object') &&
      (report.success === false || (failedCount !== null && failedCount > 0) || hasSuiteFailure)

    if (explicitFailure) {
      const tests = Number.isInteger(report.numTotalTests) && report.numTotalTests >= 0 ? report.numTotalTests : null
      const passed =
        Number.isInteger(report.numPassedTests) && report.numPassedTests >= 0 ? report.numPassedTests : undefined
      const skipped =
        (Number.isInteger(report.numPendingTests) ? report.numPendingTests : 0) +
        (Number.isInteger(report.numTodoTests) ? report.numTodoTests : 0)
      return {
        ...base,
        tests,
        ...(passed !== undefined ? { passed } : {}),
        skipped,
        status: 'failed',
        detail: failedCount && failedCount > 0 ? `Vitest 报告 ${failedCount} 项失败` : 'Vitest 报告执行失败',
      }
    }

    const validReport =
      report &&
      ['numTotalTests', 'numPassedTests', 'numFailedTests'].every(
        (key) => Number.isInteger(report[key]) && report[key] >= 0
      ) &&
      typeof report.success === 'boolean'

    if (!validReport) {
      const reason = reportError ? `Vitest 报告解析失败（${reportError}）` : '缺少有效 Vitest 结构化报告'
      return {
        ...base,
        status: execution.code !== 0 ? 'failed' : 'completed',
        detail: `${reason}，已降级按进程退出码 ${execution.code} 记录`,
      }
    }

    const skipped = (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0)
    const passed = report.numPassedTests
    const tests = report.numTotalTests
    const counts = { ...base, tests, passed, skipped }

    if (execution.code !== 0) {
      return {
        ...counts,
        status: 'failed',
        detail: `退出码 ${execution.code}`,
      }
    }
    if (tests === 0 || skipped >= tests) {
      return {
        ...counts,
        status: 'completed',
        detail: tests === 0 ? '零用例，未执行断言' : `全部 ${tests} 项用例跳过，未执行断言`,
      }
    }
    if (passed + report.numFailedTests + skipped !== tests) {
      return {
        ...counts,
        status: 'completed',
        detail: 'Vitest 用例计数不完整，降级为进程完成（未确认断言统计）',
      }
    }
    return {
      ...counts,
      status: 'passed',
      detail: skipped > 0 ? `通过 ${passed}/${tests}（跳过 ${skipped} 项）` : '',
    }
  }

  if (protocol === 'node') {
    const testsMatch = text.match(/^# tests (\d+)$/m)
    const passMatch = text.match(/^# pass (\d+)$/m)
    const failMatch = text.match(/^# fail (\d+)$/m)
    const cancelledMatch = text.match(/^# cancelled (\d+)$/m)
    const hasDuration = /^# duration_ms [\d.]+$/m.test(text)
    const tests = testsMatch ? Number(testsMatch[1]) : null
    const passed = passMatch ? Number(passMatch[1]) : 0
    const failed = failMatch ? Number(failMatch[1]) : 0
    const cancelled = cancelledMatch ? Number(cancelledMatch[1]) : 0
    const skipped =
      Number(text.match(/^# skipped (\d+)$/m)?.[1] ?? 0) +
      Number(text.match(/^# todo (\d+)$/m)?.[1] ?? 0)

    // TODO/SKIP 指令中的 not ok 是合法待办或跳过；只有无指令的失败行才补充失败信号。
    const hasNotOk = text.split(/\r?\n/).some(
      (line) => /^[ \t]*not ok\b/.test(line) && !/[ \t]+#[ \t]*(?:TODO|SKIP)\b/i.test(line)
    )
    if (execution.code !== 0 || failed > 0 || cancelled > 0 || hasNotOk) {
      return {
        ...base,
        tests,
        passed,
        skipped,
        status: 'failed',
        detail:
          failed > 0
            ? `Node TAP 报告 ${failed} 项失败`
            : hasNotOk
              ? 'Node TAP 报告存在未通过用例（not ok）'
              : cancelled > 0
                ? `Node TAP 报告 ${cancelled} 项取消`
                : `退出码 ${execution.code}`,
      }
    }

    const validTap = tests !== null && hasDuration && passed + failed + cancelled + skipped === tests
    if (!validTap) {
      return {
        ...base,
        tests,
        passed,
        skipped,
        status: 'completed',
        detail: `Node TAP 终止报告不完整，已降级按进程退出码 ${execution.code} 记录`,
      }
    }
    if (tests === 0 || skipped >= tests) {
      return {
        ...base,
        tests,
        passed,
        skipped,
        status: 'completed',
        detail: tests === 0 ? '零用例，未执行断言' : `全部 ${tests} 项用例跳过，未执行断言`,
      }
    }
    return {
      ...base,
      tests,
      passed,
      skipped,
      status: 'passed',
      detail: skipped > 0 ? `通过 ${passed}/${tests}（跳过 ${skipped} 项）` : '',
    }
  }

  if (protocol === 'taghit-script') {
    const { records, malformed } = parseTagHitScriptRecords(text)
    const cleanStr = (v) => typeof v === 'string' && v.trim().length > 0
    const branches = records.map((r) => r.adapter).filter(cleanStr)
    const branchAssertions = Object.fromEntries(
      records
        .filter((r) => cleanStr(r.adapter) && Number.isInteger(r.assertions) && r.assertions >= 0)
        .map((r) => [r.adapter, r.assertions])
    )
    const validSum = records.reduce(
      (sum, r) => sum + (Number.isInteger(r.assertions) && r.assertions > 0 ? r.assertions : 0),
      0
    )
    const hasExpectedBranches = Array.isArray(runner.expectedBranches) && runner.expectedBranches.length > 0

    if (malformed.length > 0) {
      return {
        ...base,
        branches,
        branchAssertions,
        status: 'environment-error',
        detail: '脚本结构化结果包含非法状态字段',
      }
    }
    if (!records.length) {
      if (hasExpectedBranches) {
        return {
          ...base,
          branches,
          status: 'environment-error',
          detail: `缺少预期分支结构化结果（需要：${runner.expectedBranches.join(', ')}）`,
        }
      }
      return {
        ...base,
        status: execution.code !== 0 ? 'failed' : 'completed',
        detail: `缺少脚本结构化结果，已降级按进程退出码 ${execution.code} 记录`,
      }
    }
    if (records.some((r) => r.cleanupError)) {
      return {
        ...base,
        tests: validSum || null,
        branches,
        branchAssertions,
        status: 'environment-error',
        detail: `资源清理失败：${records.find((r) => r.cleanupError).cleanupError}`,
      }
    }
    if (records.some((r) => r.status === 'failed')) {
      return {
        ...base,
        tests: validSum || null,
        branches,
        branchAssertions,
        status: 'failed',
        detail: records.find((r) => r.status === 'failed')?.message || '脚本报告断言失败',
      }
    }
    if (records.some((r) => r.status === 'error')) {
      return {
        ...base,
        tests: validSum || null,
        branches,
        branchAssertions,
        status: 'environment-error',
        detail: records.find((r) => r.status === 'error')?.message || '脚本运行环境异常',
      }
    }
    if (execution.code !== 0) {
      return {
        ...base,
        tests: validSum || null,
        branches,
        branchAssertions,
        status: 'failed',
        detail: `退出码 ${execution.code}`,
      }
    }
    const skippedBranches = records.filter((r) => r.status === 'skipped')
    if (hasExpectedBranches) {
      if (skippedBranches.length > 0) {
        return {
          ...base,
          tests: validSum || null,
          skipped: skippedBranches.length,
          branches,
          branchAssertions,
          status: 'environment-error',
          detail: `必需分支跳过（${skippedBranches.map((r) => r.adapter).join(', ')}），预期分支未完整验证`,
        }
      }
      const seen = new Set()
      const duplicates = []
      for (const adapter of branches) {
        if (seen.has(adapter)) duplicates.push(adapter)
        seen.add(adapter)
      }
      if (duplicates.length > 0) {
        return {
          ...base,
          tests: validSum || null,
          branches,
          branchAssertions,
          status: 'environment-error',
          detail: `存在重复的分支结果：${[...new Set(duplicates)].join(', ')}`,
        }
      }
      const expectedSet = new Set(runner.expectedBranches)
      const missing = runner.expectedBranches.filter((b) => !seen.has(b))
      const unexpected = branches.filter((b) => !expectedSet.has(b))
      if (missing.length > 0 || unexpected.length > 0) {
        const parts = []
        if (missing.length > 0) parts.push(`缺少：${missing.join(', ')}`)
        if (unexpected.length > 0) parts.push(`不匹配：${unexpected.join(', ')}`)
        return {
          ...base,
          tests: validSum || null,
          branches,
          branchAssertions,
          status: 'environment-error',
          detail: `预期分支不完整或不一致（${parts.join('；')}）`,
        }
      }
      if (outcome === 'assertion') {
        const invalidAssertions = records.filter((r) => !Number.isInteger(r.assertions) || r.assertions <= 0)
        if (invalidAssertions.length > 0) {
          return {
            ...base,
            tests: validSum,
            branches,
            branchAssertions,
            status: 'environment-error',
            detail: `分支缺少正整数断言计数：${invalidAssertions.map((r) => r.adapter).join(', ')}`,
          }
        }
      }
    }

    if (outcome === 'diagnostic' || records.every((r) => r.outcome === 'diagnostic')) {
      return {
        ...base,
        tests: null,
        branches,
        status: 'diagnostic-complete',
        detail: '诊断脚本完成，不作业务通过声明',
      }
    }
    if (skippedBranches.length === records.length || validSum === 0) {
      return {
        ...base,
        tests: validSum,
        skipped: skippedBranches.length,
        branches,
        branchAssertions,
        status: 'completed',
        detail: '没有执行有效断言，仅报告进程完成',
      }
    }
    return {
      ...base,
      tests: validSum,
      skipped: skippedBranches.length,
      branches,
      branchAssertions,
      status: 'passed',
    }
  }

  if (execution.code !== 0) {
    return {
      ...base,
      status: 'failed',
      detail: `退出码 ${execution.code}`,
    }
  }
  if (outcome === 'diagnostic') {
    return {
      ...base,
      status: 'diagnostic-complete',
      detail: '诊断进程完成，不作业务通过声明',
    }
  }
  return {
    ...base,
    status: 'completed',
    detail: '进程完成（无结构化用例结果，不作业务验证通过声明）',
  }
}
