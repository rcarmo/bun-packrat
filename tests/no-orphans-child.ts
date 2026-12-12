export {};

const child = Bun.spawn(['sleep', '300'], {
  stdout: 'ignore',
  stderr: 'ignore',
});
// The parent reads a raw PID, even when the runner forces ANSI colours.
process.stdout.write(`${child.pid}\n`);
await new Promise(() => {});
