import type { ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import { CloseAction, LanguageClient, State, type MessageTransports } from 'vscode-languageclient/node';
import { defaultServerCommand, serverSettings } from './server-settings';

const serverName = 'Org Mode Language Server';
const restartCommand = 'org-mode.restartLanguageServer';
const startupDeadline = 15_000;
const terminationGrace = 2_000;

let server: OrgLanguageServer | undefined;

class OrgLanguageClient extends LanguageClient {
  discarded = false;

  protected override async createMessageTransports(encoding: string): Promise<MessageTransports> {
    const transports = await super.createMessageTransports(encoding);
    if (!this.discarded) return transports;
    // The controller let go of this client before its process existed, so nothing
    // else can stop the process. Staying pending avoids a false failure notice.
    this.serverProcess?.kill('SIGKILL');
    return new Promise<never>(() => {});
  }
}

async function terminate(serverProcess: ChildProcess): Promise<void> {
  if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exited = new Promise(resolve => serverProcess.once('exit', resolve));
  serverProcess.kill();
  await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, terminationGrace); })]);
  clearTimeout(timer);
  // This does nothing if the process has already exited.
  serverProcess.kill('SIGKILL');
}

class OrgLanguageServer {
  private active: { client: OrgLanguageClient; discard: () => void } | undefined;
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
    // Discarding the client also ends a pending startup, so the operation settles.
    await this.stopClient();
    await this.operation;
  }

  private async startClient(): Promise<void> {
    let timedOut = false;
    try {
      const config = vscode.workspace.getConfiguration('org-mode');
      const launch = serverSettings(config.get('server.command', defaultServerCommand), config.get('server.args', []));
      // A server that dies during startup is reported once. Reconnecting applies
      // only to a session that initialized and that this controller still owns.
      let reconnect = false;
      const client: OrgLanguageClient = new OrgLanguageClient('org-mode', serverName, { ...launch, options: { shell: false } }, {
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
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abort!: (error: Error) => void;
      const aborted = new Promise<never>((_, reject) => { abort = reject; });
      const active = {
        client,
        discard: () => {
          reconnect = false;
          client.discarded = true;
          clearTimeout(timer);
          abort(new Error('The server was stopped.'));
        },
      };
      // The client reconnects by itself, so its state is what shows every startup.
      client.onDidChangeState(({ newState }) => {
        clearTimeout(timer);
        if (newState !== State.Starting || client.discarded) return;
        timer = setTimeout(() => {
          const error = new Error('The server did not initialize within 15 seconds.');
          if (reconnect) {
            this.operation = this.operation.then(async () => {
              if (this.active !== active) return;
              await this.stopClient();
              this.reportFailure(error, true);
            });
          } else {
            timedOut = true;
            abort(error);
          }
        }, startupDeadline);
      });
      this.active = active;
      await Promise.race([client.start(), aborted]);
      reconnect = this.active === active;
    } catch (error) {
      const hadClient = this.active !== undefined;
      await this.stopClient();
      // LanguageClient already reports connection and startup failures.
      // Settings errors and our initialization deadline need their own notice.
      this.reportFailure(error, !hadClient || timedOut);
    }
  }

  private reportFailure(error: unknown, notify: boolean): void {
    if (this.closing) return;
    const detail = error instanceof Error ? error.message : String(error);
    const recovery = 'Check that lsp-org-mode is installed and that org-mode.server.command and org-mode.server.args are correct. Then run Org Mode: Restart Language Server.';
    this.output.error(`${detail} ${recovery}`);
    if (notify) {
      void vscode.window.showErrorMessage(`Org Mode: ${detail}`, 'Show Output').then(action => {
        if (!this.closing && action === 'Show Output') this.output.show();
      });
    }
  }

  private async stopClient(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    if (!active) return;

    active.discard();
    const state = active.client.state;
    // The client forgets its process while stopping, so keep a reference.
    const serverProcess = active.client.serverProcess;
    if (state === State.Starting && serverProcess) {
      // The client cannot perform an LSP shutdown before initialize completes.
      // Terminate only the process it launched and let connection cleanup run.
      await terminate(serverProcess);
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
