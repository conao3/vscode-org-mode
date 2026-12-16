import { isAbsolute } from 'node:path';

export const defaultServerCommand = 'lsp-org-mode';

export function serverSettings(command: unknown, args: unknown): { command: string; args: string[] } {
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
    throw new Error('org-mode.server.command must be a non-empty executable name or absolute path.');
  }
  if (!isAbsolute(command) && /[/\\]/.test(command)) {
    throw new Error('org-mode.server.command must use an absolute path or a name on PATH.');
  }
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new Error('org-mode.server.args must be an array of strings without NUL characters.');
  }
  return { command, args: [...args] };
}
