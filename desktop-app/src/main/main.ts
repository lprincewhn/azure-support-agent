import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import type { CheckItem, DraftPreview } from '../shared/types';
import { AzureCli } from './azure';
import { Catalog, defaultCatalogDirectory } from './catalog';
import { buildChildEnv, classifyRunFailure, firstLines, runProcess } from './exec';
import { resolveAz, resolveClaude } from './executables';
import { registerIpc } from './ipc';
import { ClaudeCodeModel } from './model';
import { SupportService } from './service';
import { SettingsStore } from './settings';

const rendererFile = path.join(__dirname, '..', 'web', 'renderer', 'index.html');
const rendererUrl = pathToFileURL(rendererFile).toString();
let mainWindow: BrowserWindow | undefined;

function formatPreview(preview: DraftPreview): string {
  const f = preview.fields;
  return [
    `订阅：${preview.subscriptionName} (${f.subscriptionId})`,
    `服务：${f.serviceName}`,
    `问题分类：${f.classificationName}`,
    `严重级别：${f.severity}`,
    `受影响资源：${f.technicalResourceId || '（未指定）'}`,
    `联系人：${f.contact.firstName} ${f.contact.lastName} <${f.contact.email}>`,
    `标题：${f.title}`,
    '',
    `描述：\n${f.description.length > 1500 ? `${f.description.slice(0, 1500)}…` : f.description}`,
    '',
    `将执行的命令：\n${preview.command}`,
  ].join('\n');
}

async function confirmSubmit(preview: DraftPreview): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    title: '确认提交 Azure 支持工单',
    message: '即将使用当前 Azure CLI 身份创建真实的支持工单。请确认以下内容：',
    detail: formatPreview(preview),
    buttons: ['取消', '确认提交'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const result = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
  return result.response === 1;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'Azure 技术支持助手',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  mainWindow.removeMenu();
  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/portal\.azure\.com\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (url !== rendererUrl) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
  void mainWindow.loadFile(rendererFile);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const userData = app.getPath('userData');
  const settings = new SettingsStore(path.join(userData, 'settings.json'));
  const azure = new AzureCli(runProcess, () => resolveAz(settings.get().azExecutable));
  const catalog = new Catalog(defaultCatalogDirectory(app.getAppPath(), process.resourcesPath), azure);
  const model = new ClaudeCodeModel(runProcess, () => resolveClaude(settings.get().claudeExecutable), path.join(userData, 'model-workdir'));

  const modelCheck = async (): Promise<CheckItem> => {
    const exe = resolveClaude(settings.get().claudeExecutable);
    const output = await runProcess(exe.file, [...exe.prefixArgs, '--version'], {
      timeoutMs: 20_000,
      maxOutputBytes: 64 * 1024,
      env: buildChildEnv(process.env, ['ANTHROPIC_', 'CLAUDE_'], exe.env),
    });
    if (output.code === 0 && !output.timedOut && !output.spawnError) {
      return { ok: true, detail: `Claude Code ${firstLines(output.stdout.trim(), 80)}（首次对话时验证模型访问）` };
    }
    return { ok: false, error: classifyRunFailure(output, 'model') };
  };

  const service = new SupportService({
    azure,
    catalog,
    settings,
    model: () => model,
    modelCheck,
    confirmSubmit,
    notifySession: (summary) => mainWindow?.webContents.send('session-updated', { session: summary }),
  });

  registerIpc(ipcMain, service, settings, (event) => {
    const url = event.senderFrame?.url ?? '';
    return url === rendererUrl;
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
