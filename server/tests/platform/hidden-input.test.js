import assert from "node:assert/strict";
import test from "node:test";
import { maskReadlineInput } from "../../scripts/platform/hidden-input.js";

test("readline password echo is replaced with asterisks and restored afterward", () => {
  const writes = [];
  const original = () => {};
  const rl = { line: "", cursor: 0, _writeToOutput: original };
  const restore = maskReadlineInput(rl, "New owner password: ", { write: (text) => writes.push(text) });

  rl._writeToOutput("New owner password: ");
  rl.line = "aSensitivePassword";
  rl.cursor = rl.line.length;
  rl._writeToOutput(rl.line);

  const output = writes.join("");
  assert.ok(output.includes("New owner password: ******************"));
  assert.ok(!output.includes("aSensitivePassword"));

  rl._writeToOutput("\r\n");
  restore();
  assert.equal(rl._writeToOutput, original);
  assert.equal(writes.filter((text) => text === "\n").length, 1);
});

test("readline masking tracks edits and cursor movement without outputting input", () => {
  const writes = [];
  const rl = { line: "", cursor: 0, _writeToOutput() {} };
  const restore = maskReadlineInput(rl, "Password: ", { write: (text) => writes.push(text) });

  rl._writeToOutput("Password: ");
  rl.line = "secret";
  rl.cursor = 3;
  rl._writeToOutput("secret");

  const output = writes.join("");
  assert.ok(output.includes("Password: ******\x1b[K\x1b[3D"));
  assert.ok(!output.includes("secret"));
  restore();
});
