import * as fs from 'fs';
import type { AppError, Result } from '../shared/types';
import { buildChildEnv, classifyRunFailure, firstLines, type ProcessRunner, redact } from './exec';
import type { Executable } from './executables';

const CLAUDE_ENV_PREFIXES = ['ANTHROPIC_', 'CLAUDE_', 'AWS_', 'GOOGLE_', 'VERTEX_', 'CLOUD_ML_'];

/**
 * Claude Code invoked as a plain text model: no tools, no MCP servers, no session persistence and an
 * empty working directory, so it cannot read files, run commands or call Azure on the user's behalf.
 */
export class ClaudeCodeModel {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly executable: () => Executable,
    private readonly workDir: string,
    private readonly timeoutMs = 180_000,
  ) {}

  static args(): string[] {
    return ['-p', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];
  }

  async complete(prompt: string, signal?: AbortSignal): Promise<Result<string>> {
    fs.mkdirSync(this.workDir, { recursive: true });
    const exe = this.executable();
    const output = await this.runner(exe.file, [...exe.prefixArgs, ...ClaudeCodeModel.args()], {
      timeoutMs: this.timeoutMs,
      maxOutputBytes: 4 * 1024 * 1024,
      signal,
      stdin: prompt,
      cwd: this.workDir,
      env: buildChildEnv(process.env, CLAUDE_ENV_PREFIXES, exe.env),
    });
    if (output.timedOut || output.cancelled || output.spawnError || output.truncated) {
      return { ok: false, error: classifyRunFailure(output, 'model') };
    }
    return parseClaudeOutput(output.stdout, output.stderr, output.code);
  }
}

export function parseClaudeOutput(stdout: string, stderr: string, code: number | null): Result<string> {
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    parsed = undefined;
  }
  if (!parsed) {
    const error: AppError = {
      kind: 'model',
      message: `模型服务没有返回有效结果${code !== 0 ? `（退出码 ${String(code)}）` : ''}。`,
      hint: firstLines(redact(stderr || stdout), 400) || undefined,
    };
    return { ok: false, error };
  }
  const text = typeof parsed.result === 'string' ? parsed.result : '';
  if (parsed.is_error === true || code !== 0) {
    return { ok: false, error: { kind: 'model', message: '模型调用失败。', hint: firstLines(redact(text || stderr), 400) } };
  }
  if (!text.trim()) return { ok: false, error: { kind: 'model', message: '模型返回了空结果。' } };
  return { ok: true, value: text };
}

/** Extracts the first JSON object from model output (it may be wrapped in a code fence). */
export function extractJsonObject(text: string): Record<string, unknown> | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const value = JSON.parse(candidate.slice(start, end + 1));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
