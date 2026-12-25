import * as vscode from 'vscode';
import { CloseAction, LanguageClient, State } from 'vscode-languageclient/node';
import { defaultServerCommand, serverSettings } from './server-settings';

const serverName = 'Org Mode Language Server';
const restartCommand = 'org-mode.restartLanguageServer';
const startupDeadline = 15_000;

let server: OrgLanguageServer | undefined;

class OrgLanguageServer {
  private active: { client: LanguageClient; suppressReconnect: () => void } | undefined;
  private operation = Promise.resolve();
  private closing = false;
  private restarting: Promise<void> | undefined;

  constructor(private readonly output: vscode.LogOutputChannel) {}

  start(): void {
    this.operation = this.startClient();
  }

  restart(): Promise<void> {
    // Repeated invocations share one restart, including one queued behind startup.
    if (!this.restarting) {
      this.operation = this.operation.then(async () => {
        if (this.closing) return;
        await this.stopClient();
        if (!this.closing) await this.startClient();
      });
      this.restarting = this.operation.finally(() => { this.restarting = undefined; });
    }
    return this.restarting;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.active?.suppressReconnect();
    if (this.active?.client.state === State.Starting) {
      this.active.client.serverProcess?.kill();
    }
    await this.operation;
    await this.stopClient();
  }

  private async startClient(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      const config = vscode.workspace.getConfiguration('org-mode');
      const launch = serverSettings(config.get('server.command', defaultServerCommand), config.get('server.args', []));
      // A server that dies during startup is reported once. Reconnecting applies
      // only to a session that initialized and that this controller still owns.
      let reconnect = false;
      const client: LanguageClient = new LanguageClient('org-mode', serverName, { ...launch, options: { shell: false } }, {
        documentSelector: [{ scheme: 'file', language: 'org-mode' }],
        outputChannel: this.output,
        errorHandler: {
          error: (...args) => defaultErrorHandler.error(...args),
          closed: () => reconnect
            ? defaultErrorHandler.closed()
            : { action: CloseAction.DoNotRestart, handled: true },
        },
      });
      const defaultErrorHandler = client.createDefaultErrorHandler();
      const active = { client, suppressReconnect: () => { reconnect = false; } };
      this.active = active;
      await Promise.race([
        client.start(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('The server did not initialize within 15 seconds.'));
          }, startupDeadline);
        }),
      ]);
      reconnect = !this.closing && this.active === active;
    } catch (error) {
      const hadClient = this.active !== undefined;
      await this.stopClient();
      if (!this.closing) {
        const detail = error instanceof Error ? error.message : String(error);
        const recovery = 'Check that lsp-org-mode is installed and that org-mode.server.command and org-mode.server.args are correct. Then run Org Mode: Restart Language Server.';
        this.output.error(`${detail} ${recovery}`);
        // LanguageClient already reports connection and startup failures.
        // Settings errors and our initialization deadline need their own notice.
        if (!hadClient || timedOut) {
          void vscode.window.showErrorMessage(`Org Mode: ${detail}`, 'Show Output').then(action => {
            if (!this.closing && action === 'Show Output') this.output.show();
          });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async stopClient(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    if (!active) return;

    active.suppressReconnect();
    const state = active.client.state;
    // The client forgets its process while stopping, so keep a reference.
    const serverProcess = active.client.serverProcess;
    if (state === State.Starting) {
      // The client cannot perform an LSP shutdown before initialize completes.
      // Terminate only the process it launched and let connection cleanup run.
      serverProcess?.kill();
    }
    try {
      await active.client.dispose();
    } catch (error) {
      if (state === State.Starting || state === State.StartFailed) {
        // No initialized LSP session exists to shut down.
        return;
      }
      this.output.error('The Org Mode language server did not shut down cleanly and was terminated.', error);
      // Do not leave an unresponsive server behind, even when the extension host exits next.
      serverProcess?.kill('SIGKILL');
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel(serverName, { log: true });
  const controller = new OrgLanguageServer(output);
  server = controller;
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('org-mode.hello', () => vscode.window.showInformationMessage('Hello, world!')),
    vscode.commands.registerCommand(restartCommand, () => controller.restart()),
  );
  controller.start();
}

export async function deactivate(): Promise<void> {
  const controller = server;
  server = undefined;
  await controller?.close();
}
