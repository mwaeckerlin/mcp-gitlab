import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { TOKEN_FILE_DIRECTORY, loadToken, loadTokenFile } from "./token-file.js";

const DIR = mkdtempSync(join(tmpdir(), "mcp-gitlab-token-file-"));
after(() => rmSync(DIR, { recursive: true, force: true }));

function secret(name: string, content: string): string {
  const path = join(DIR, name);
  writeFileSync(path, content);
  return path;
}

test("loadTokenFile: reads the token from the file GITLAB_TOKEN_FILE names", () => {
  assert.equal(loadTokenFile({ GITLAB_TOKEN_FILE: secret("plain", "glpat-from-file") }, "GITLAB_TOKEN_FILE"), "glpat-from-file");
});

test("loadTokenFile: the line breaks at the end of the file fall away", () => {
  assert.equal(loadTokenFile({ F: secret("lf", "tok_lf\n") }, "F"), "tok_lf");
  assert.equal(loadTokenFile({ F: secret("crlf", "tok_crlf\r\n") }, "F"), "tok_crlf");
  assert.equal(loadTokenFile({ F: secret("lflf", "tok_two\n\n") }, "F"), "tok_two");
});

// a line break inside the token makes Node refuse the Authorization header, so
// every request would end in a 500 without a cause; the start refuses it instead
test("loadTokenFile: a line break or another control character inside the token in the file stops the start, without the token", () => {
  for (const [name, content, kind] of [
    ["inside-lf", "first_secret\nsecond_secret\n", "a line break"],
    ["inside-cr", "first_secret\rsecond_secret", "a line break"],
    ["inside-tab", "first_secret\tsecond_secret", "a control character"],
    ["inside-del", "first_secret\u007fsecond_secret", "a control character"]
  ]) {
    const path = secret(name, content);
    assert.throws(
      () => loadTokenFile({ GITLAB_TOKEN_FILE: path }, "GITLAB_TOKEN_FILE"),
      (error: Error) => error.message === `GITLAB_TOKEN_FILE names ${path}, which holds ${kind} inside the token` && !error.message.includes("secret"),
      name
    );
  }
});

test("loadToken: a line break or another control character inside the variable or the file stops the start, without the token", () => {
  assert.throws(
    () => loadToken({ MCP_AUTH_TOKEN: "first_secret\nsecond_secret" }, "MCP_AUTH_TOKEN", "MCP_AUTH_TOKEN_FILE"),
    (error: Error) => error.message === "MCP_AUTH_TOKEN holds a line break inside the token"
  );
  assert.throws(
    () => loadToken({ MCP_AUTH_TOKEN: "first_secret\u0001second_secret" }, "MCP_AUTH_TOKEN", "MCP_AUTH_TOKEN_FILE"),
    (error: Error) => error.message === "MCP_AUTH_TOKEN holds a control character inside the token"
  );
  const path = secret("auth-inside", "first_secret\nsecond_secret\n");
  assert.throws(
    () => loadToken({ MCP_AUTH_TOKEN_FILE: path }, "MCP_AUTH_TOKEN", "MCP_AUTH_TOKEN_FILE"),
    (error: Error) => error.message === `MCP_AUTH_TOKEN_FILE names ${path}, which holds a line break inside the token`
  );
});

test("loadTokenFile: an unset or blank variable gives no token", () => {
  assert.equal(loadTokenFile({}, "F"), undefined);
  assert.equal(loadTokenFile({ F: "  " }, "F"), undefined);
});

test("loadTokenFile: a missing file stops the start and names the variable and the path", () => {
  const path = join(DIR, "missing");
  assert.throws(
    () => loadTokenFile({ GITLAB_TOKEN_FILE: path }, "GITLAB_TOKEN_FILE"),
    (error: Error) => error.message === `GITLAB_TOKEN_FILE names ${path}, which cannot be read: it does not exist`
  );
});

test("loadTokenFile: a directory stops the start", () => {
  assert.throws(() => loadTokenFile({ F: DIR }, "F"), new RegExp(`F names ${DIR}, which cannot be read: it is a directory`));
});

test("loadTokenFile: an unreadable file stops the start", () => {
  const path = secret("unreadable", "tok_hidden");
  chmodSync(path, 0o000);
  // root reads every file whatever its mode, so the permission case is simulated there
  const read = process.getuid?.() === 0
    ? () => { throw Object.assign(new Error("EACCES"), { code: "EACCES" }); }
    : undefined;
  assert.throws(
    () => loadTokenFile({ F: path }, "F", read),
    (error: Error) => error.message === `F names ${path}, which cannot be read: the server has no permission to read it`
  );
});

// the permission model exists only in the executable of the image, so its refusal is simulated here;
// tests/image-contract.sh › token_file_outside_the_permitted_directory shows it in the image
test("loadTokenFile: a file the permission model refuses stops the start and names the permitted directory", () => {
  const read = () => { throw Object.assign(new Error("Access to this API has been restricted"), { code: "ERR_ACCESS_DENIED" }); };
  assert.throws(
    () => loadTokenFile({ F: "/etc/hostname" }, "F", read),
    (error: Error) => error.message === `F names /etc/hostname, which cannot be read: the permission model of the image lets the server read token files below ${TOKEN_FILE_DIRECTORY} only (ERR_ACCESS_DENIED); mount the file below ${TOKEN_FILE_DIRECTORY}, such as ${TOKEN_FILE_DIRECTORY}/secrets/<name>, and point F at it`
  );
});

test("loadTokenFile: an empty file, or one with line breaks only, stops the start", () => {
  for (const [name, content] of [["empty", ""], ["newline", "\n"], ["blank", "  \r\n"]]) {
    const path = secret(name, content);
    assert.throws(() => loadTokenFile({ F: path }, "F"), (error: Error) => error.message === `F names ${path}, which is empty`);
  }
});

test("loadToken: the variable alone is read and trimmed", () => {
  assert.equal(loadToken({ T: "  tok_env  " }, "T", "F"), "tok_env");
});

test("loadToken: the file alone is read", () => {
  assert.equal(loadToken({ F: secret("auth", "tok_file\n") }, "T", "F"), "tok_file");
});

test("loadToken: neither set, or both blank, gives no token", () => {
  assert.equal(loadToken({}, "T", "F"), undefined);
  assert.equal(loadToken({ T: "  ", F: "" }, "T", "F"), undefined);
});

test("loadToken: both set stops the start and names both variables, without the token", () => {
  assert.throws(
    () => loadToken({ MCP_AUTH_TOKEN: "tok_env", MCP_AUTH_TOKEN_FILE: secret("both", "tok_file") }, "MCP_AUTH_TOKEN", "MCP_AUTH_TOKEN_FILE"),
    (error: Error) => /MCP_AUTH_TOKEN and MCP_AUTH_TOKEN_FILE are both set/.test(error.message) && !error.message.includes("tok_")
  );
});
