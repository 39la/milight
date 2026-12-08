import {
  booleanValue,
  isRecord,
  numberValue,
  optionalString,
  splitStringValues,
  stringArrayValue,
  stringValue,
} from "../src/lib/http.ts";
import {
  parseNoteId,
  parsePagination,
  parseUserRef,
  parseVisibility,
} from "../src/api/misskey/params.ts";

/**
 * Jazzer.js target for the lenient HTTP input readers and Misskey params.
 *
 * The target only invokes the functions; an uncaught exception is the bug.
 * Malformed input is expected to become null / a default / "invalid".
 */
export function fuzz(data: Uint8Array): void {
  const text = new TextDecoder().decode(data);
  const values = { value: text, text };

  stringValue(values, "value");
  optionalString(values, "value");
  stringArrayValue(values, "value");
  splitStringValues(values, ["value"]);
  numberValue(values, "value");
  booleanValue(text);

  parsePagination({ limit: text, untilId: text, sinceId: text });
  parseUserRef({ username: text, host: text });
  parseNoteId({ noteId: text });
  parseVisibility(text);

  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      stringValue(parsed, "value");
      optionalString(parsed, "value");
      stringArrayValue(parsed, "value");
      splitStringValues(parsed, ["value"]);
      numberValue(parsed, "value");
      booleanValue(parsed.value);
      parsePagination(parsed);
      parseUserRef(parsed);
      parseNoteId(parsed);
      parseVisibility(typeof parsed.value === "string" ? parsed.value : null);
    }
  } catch {
    // Non-JSON input is expected.
  }
}
