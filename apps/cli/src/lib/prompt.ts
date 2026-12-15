import * as readline from 'readline';
import { Writable } from 'stream';

export async function prompt(
  question: string,
  options: { silent?: boolean } = {},
): Promise<string> {
  return new Promise((resolve) => {
    const output = options.silent
      ? new Writable({ write: (_chunk, _enc, cb) => cb() })
      : process.stdout;
    const useTerminal = options.silent
      ? Boolean(process.stdin.isTTY)
      : Boolean(process.stdout.isTTY);

    if (options.silent) {
      process.stdout.write(question);
    }

    const rl = readline.createInterface({
      input: process.stdin,
      output,
      terminal: useTerminal,
    });

    let settled = false;
    const finish = (answer: string) => {
      if (settled) return;
      settled = true;
      rl.close();
      if (options.silent && process.stdin.isTTY) {
        process.stdout.write('\n');
      }
      resolve(answer.trim());
    };

    // EOF (e.g. a piped/closed stdin) must not hang the prompt forever:
    // resolve with an empty string so callers can treat it as "no input".
    rl.on('close', () => {
      if (!settled) {
        settled = true;
        resolve('');
      }
    });

    rl.question(options.silent ? '' : question, (answer) => {
      finish(answer);
    });
  });
}
