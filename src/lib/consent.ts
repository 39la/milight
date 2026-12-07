/**
 * Consent decisions for the OAuth and MiAuth screens.
 *
 * The form submits `action=allow` or `action=deny`. Anything else is a
 * malformed request; callers must not treat it as approval.
 */
export type ConsentAction = "allow" | "deny";

export function parseConsentAction(
  values: Record<string, unknown>,
): ConsentAction | null {
  const value = values.action;
  return value === "allow" || value === "deny" ? value : null;
}
