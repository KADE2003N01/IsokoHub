export function maskReadlineInput(rl, prompt, output = process.stdout) {
  const original = rl._writeToOutput;
  let newlineWritten = false;
  rl._writeToOutput = (text) => {
    if (String(text).includes("\n")) {
      output.write("\n");
      newlineWritten = true;
      return;
    }

    const line = typeof rl.line === "string" ? rl.line : "";
    const cursor = Number.isInteger(rl.cursor) ? Math.max(0, Math.min(rl.cursor, line.length)) : line.length;
    output.write(`\r${prompt}${"*".repeat(line.length)}\x1b[K`);
    if (cursor < line.length) output.write(`\x1b[${line.length - cursor}D`);
  };

  return () => {
    rl._writeToOutput = original;
    if (!newlineWritten) output.write("\n");
  };
}
