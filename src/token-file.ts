import { readFileSync } from "node:fs";

export type ReadTextFile = (path: string) => string;

const readUtf8: ReadTextFile = (path) => readFileSync(path, "utf8");

/** The one directory the permission model of the image lets the server read, `--allow-fs-read` in sea/config.json. */
export const TOKEN_FILE_DIRECTORY = "/run";

function unreadableReason(error: unknown, fileVariable: string): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "it does not exist";
  if (code === "EACCES" || code === "EPERM") return "the server has no permission to read it";
  if (code === "EISDIR") return "it is a directory";
  if (code === "ERR_ACCESS_DENIED") {
    return `the permission model of the image lets the server read token files below ${TOKEN_FILE_DIRECTORY} only (ERR_ACCESS_DENIED); mount the file below ${TOKEN_FILE_DIRECTORY}, such as ${TOKEN_FILE_DIRECTORY}/secrets/<name>, and point ${fileVariable} at it`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Returns the token unchanged, or refuses it when a line break or another
 * control character stands inside it. Node refuses such a value in the
 * Authorization header, and every request would end in a 500 without a cause;
 * `subject` names where the token came from, never the token itself.
 */
function withoutControlCharacters(token: string, subject: string): string {
  const inside = token.match(/[\u0000-\u001f\u007f]/)?.[0];
  if (inside !== undefined) {
    throw new Error(`${subject} holds ${inside === "\n" || inside === "\r" ? "a line break" : "a control character"} inside the token`);
  }
  return token;
}

/**
 * Returns the token from the file that `fileVariable` names, typically a
 * Docker secret under /run/secrets; undefined when the variable is empty. The
 * line breaks at the end of the file fall away. A file that is missing,
 * unreadable or empty, or a line break or another control character inside
 * the token, stops the start.
 */
export function loadTokenFile(env: NodeJS.ProcessEnv, fileVariable: string, readFile: ReadTextFile = readUtf8): string | undefined {
  const path = env[fileVariable]?.trim() || undefined;
  if (path === undefined) {
    return undefined;
  }

  let content: string;
  try {
    content = readFile(path);
  } catch (error: unknown) {
    throw new Error(`${fileVariable} names ${path}, which cannot be read: ${unreadableReason(error, fileVariable)}`);
  }

  const token = content.replace(/[\r\n]+$/, "");
  if (token.trim().length === 0) {
    throw new Error(`${fileVariable} names ${path}, which is empty`);
  }
  return withoutControlCharacters(token, `${fileVariable} names ${path}, which`);
}

/**
 * Returns the token from `variable`, or from the file that `fileVariable`
 * names; undefined when neither is set. Both set, or a line break or another
 * control character inside the token, stops the start.
 */
export function loadToken(
  env: NodeJS.ProcessEnv,
  variable: string,
  fileVariable: string,
  readFile: ReadTextFile = readUtf8
): string | undefined {
  const direct = env[variable]?.trim() || undefined;
  const path = env[fileVariable]?.trim() || undefined;

  if (direct !== undefined && path !== undefined) {
    throw new Error(`${variable} and ${fileVariable} are both set; set only one of them`);
  }
  if (path === undefined) {
    return direct === undefined ? undefined : withoutControlCharacters(direct, variable);
  }
  return loadTokenFile(env, fileVariable, readFile);
}
