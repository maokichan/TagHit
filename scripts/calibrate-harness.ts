/**
 * 校准与宿主自检的统一终止协议辅助（仅负责结构化结果记录与收尾错误暴露，不含业务规则）。
 */

export interface ScriptBranchRecord {
  taghitTest: 1
  scenario: string
  adapter: string
  outcome: 'assertion' | 'diagnostic'
  status: 'passed' | 'completed' | 'failed' | 'skipped' | 'error'
  assertions?: number
  message?: string
  cleanupError?: string
}

export function emitScriptRecord(record: ScriptBranchRecord): void {
  console.log(JSON.stringify(record))
}

export async function runCalibrationBranch(
  scenario: string,
  adapter: string,
  fn: () => Promise<number> | number
): Promise<void> {
  try {
    const assertions = await fn()
    emitScriptRecord({
      taghitTest: 1,
      scenario,
      adapter,
      outcome: 'assertion',
      status: 'passed',
      assertions,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    emitScriptRecord({
      taghitTest: 1,
      scenario,
      adapter,
      outcome: 'assertion',
      status: 'failed',
      message,
    })
    throw error
  }
}
