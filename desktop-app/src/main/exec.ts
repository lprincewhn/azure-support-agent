import { spawn } from 'child_process';
import type { AppError } from '../shared/types';

export interface RunOptions {
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  stdin?: string;
  cwd?: string;
  env: NodeJS.ProcessEnv;
}

export interface RunOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  truncated: boolean;
  spawnError?: NodeJS.ErrnoException;
}

export type ProcessRunner = (file: string, args: string[], options: RunOptions) => Promise<RunOutput>;

/**
 * Runs a fixed executable with an argument array. Never uses a shell, enforces a timeout and
 * output limit, and kills the child when the abort signal fires.
 */
export const runProcess: ProcessRunner = (file, args, options) =>
  new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    if (options.signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', timedOut, cancelled: true, truncated });
      return;
    }

    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const kill = () => {
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      kill();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (result: RunOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      if (outBytes + chunk.length > options.maxOutputBytes) {
        truncated = true;
        kill();
        return;
      }
      outBytes += chunk.length;
      out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errBytes < 64 * 1024) {
        errBytes += chunk.length;
        err.push(chunk);
      }
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ code: null, stdout: '', stderr: '', timedOut, cancelled, truncated, spawnError: error });
    });
    child.on('close', (code) => {
      finish({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        cancelled,
        truncated,
      });
    });

    child.stdin.on('error', () => undefined);
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin, 'utf8');
    } else {
      child.stdin.end();
    }
  });

const BASE_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'USERNAME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'REQUESTS_CA_BUNDLE', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR',
];

/** Builds a minimal child environment: base OS variables plus variables matching the allowed prefixes. */
export function buildChildEnv(
  source: NodeJS.ProcessEnv,
  allowedPrefixes: string[],
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASE_ENV_KEYS) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && allowedPrefixes.some((prefix) => key.toUpperCase().startsWith(prefix))) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

const REDACTIONS: Array<[RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]'],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/((?:access|refresh|id)_?token|api[_-]?key|client_secret|password|secret)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[REDACTED]'],
  [/sk-[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
];

/** Removes tokens, keys and e-mail addresses from text that may be shown in errors or logs. */
export function redact(text: string): string {
  let result = text;
  for (const [pattern, replacement] of REDACTIONS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function firstLines(text: string, maxChars = 600): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}…` : trimmed;
}

/** Converts a non-successful run into a classified, redacted error. */
export function classifyRunFailure(output: RunOutput, tool: 'az' | 'model'): AppError {
  if (output.cancelled) return { kind: 'cancelled', message: '请求已取消。' };
  if (output.timedOut) return { kind: 'timeout', message: '执行超时，已终止子进程。', hint: '请检查网络后重试。' };
  if (output.spawnError) {
    if (output.spawnError.code === 'ENOENT') {
      return tool === 'az'
        ? { kind: 'missing-cli', message: '未找到 Azure CLI。', hint: '请安装 Azure CLI（https://aka.ms/installazurecli），或在设置中指定 az 路径。' }
        : { kind: 'model', message: '未找到 Claude Code CLI。', hint: '请安装并登录 Claude Code，或在设置中指定可执行文件路径；也可切换为“不使用模型”。' };
    }
    return { kind: 'unknown', message: `无法启动子进程：${redact(output.spawnError.message)}` };
  }
  if (output.truncated) return { kind: 'unknown', message: '输出超过大小限制，已终止。', hint: '请缩小查询范围。' };

  const stderr = redact(output.stderr);
  const lower = stderr.toLowerCase();
  if (tool === 'az') {
    if (lower.includes("please run 'az login'") || lower.includes('az login') && lower.includes('not logged')) {
      return { kind: 'not-logged-in', message: 'Azure CLI 未登录。', hint: '请在终端运行 az login 后重新检查。' };
    }
    if (/aadsts(50173|70043|700082|50078|50076)|token.*expired|refresh token has expired|interaction is required/.test(lower)) {
      return { kind: 'auth-expired', message: 'Azure 登录已过期或需要重新认证。', hint: '请在终端重新运行 az login。' };
    }
    if (lower.includes('authorizationfailed') || lower.includes('does not have authorization') || lower.includes('forbidden')) {
      return { kind: 'permission', message: '当前身份没有执行该操作的权限。', hint: firstLines(stderr, 300) };
    }
    if (lower.includes("'support' is misspelled") || lower.includes('extension') && lower.includes('support') && lower.includes('not installed')) {
      return { kind: 'missing-extension', message: '未安装 Azure CLI support 扩展。', hint: '请在终端运行 az extension add --name support。' };
    }
    if (lower.includes('subscriptionnotfound') || lower.includes('subscription') && lower.includes("doesn't exist")) {
      return { kind: 'not-found', message: '找不到订阅或当前身份无权访问该订阅。' };
    }
    if (/connectionerror|max retries exceeded|name resolution|timed out|connection reset|getaddrinfo|ssl/.test(lower)) {
      return { kind: 'network', message: '网络错误，无法访问 Azure。', hint: firstLines(stderr, 300) };
    }
  }
  return { kind: tool === 'model' ? 'model' : 'unknown', message: firstLines(stderr) || `进程退出码 ${String(output.code)}` };
}
