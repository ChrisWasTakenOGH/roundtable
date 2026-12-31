// Start a CLI the same way on Linux, macOS and Windows. On Windows, npm installs CLIs as .cmd shims, which only run through
// the shell, so arguments are quoted for cmd.exe. Prompts never go on the command line: they go through stdin or a file.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

const quote = (a: string) => (a === "" ? '""' : /[\s"&|<>^%]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

export function run(cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
  if (process.platform !== "win32") return spawn(cmd, args, opts);
  return spawn([quote(cmd), ...args.map(quote)].join(" "), [], { ...opts, shell: true, windowsHide: true });
}
