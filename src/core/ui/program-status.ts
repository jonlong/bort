export type ProgramStatus = {
  state: "idle" | "working" | "blocked" | "done" | "error";
  message?: string;
  title?: string;
  app?: string;
  kind?: "question" | "permission" | "auth";
};

/** Status text is plain, single-line UTF-8, not terminal controls or markup. */
export function programStatusText(value: string, limit = 2048): string {
  const clean = value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
  let result = "";
  let bytes = 0;
  for (const character of clean) {
    bytes += Buffer.byteLength(character, "utf8");
    if (bytes > limit) break;
    result += character;
  }
  return result;
}

/** Generic Program Status Protocol (OSC 7501). The terminal decides presentation. */
export function encodeProgramStatus(status: ProgramStatus): string {
  const fields = [`state=${status.state}`];
  if (status.app && /^[A-Za-z0-9_.+-]{1,32}$/.test(status.app)) fields.push(`app=${status.app}`);
  if (status.title) fields.push(`title=${Buffer.from(programStatusText(status.title, 192)).toString("base64")}`);
  if (status.message) fields.push(`msg=${Buffer.from(programStatusText(status.message)).toString("base64")}`);
  if (status.state === "blocked" && status.kind) fields.push(`kind=${status.kind}`);
  return `\x1b]7501;${fields.join(":")}\x1b\\`;
}

export const clearProgramStatus = "\x1b]7501;state=clear\x1b\\";
