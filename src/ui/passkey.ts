import type { Context } from "hono";
import { html, raw } from "hono/html";
import { NONCE } from "hono/secure-headers";

import type { AppEnv } from "../types.ts";
import { layout } from "./layout.ts";

/**
 * HTML and browser-side glue for passkey sign-in.
 *
 * The browser code only converts the JSON option/response shapes from
 * `@simplewebauthn/server` to the `ArrayBuffer` shapes `navigator.credentials`
 * expects. Verification always happens on the server.
 */

/** Generates (or reuses) the CSP nonce for this response. */
function nonceOf(c: Context<AppEnv>): string {
  NONCE(c, "script-src");
  return c.get("secureHeadersNonce") ?? "";
}

/** Rejects absolute URLs so `return_to` cannot become an open redirect. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value === "") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || /\p{Cc}/u.test(value)) return "/";
  if (value.length > 2000) return "/";
  return value;
}

const CLIENT_HELPERS = String.raw`
function b64urlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function bytesToB64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function encoderResults(credential) {
  return credential.getClientExtensionResults
    ? credential.getClientExtensionResults()
    : {};
}
function rpIdCoversHost(rpId) {
  const host = location.hostname;
  return host === rpId || host.endsWith("." + rpId);
}
async function ensureRpIdUsable(rpId, instanceOrigin) {
  if (!rpId || rpIdCoversHost(rpId)) return;
  let capabilities;
  try {
    capabilities = await window.PublicKeyCredential.getClientCapabilities?.();
  } catch {
    return;
  }
  if (capabilities?.relatedOrigins === false) {
    throw new Error(
      "This browser cannot use passkeys on " +
        location.host +
        ". Open " +
        instanceOrigin +
        " instead.",
    );
  }
}
`;

const SIGN_IN_SCRIPT = `${CLIENT_HELPERS}
const config = JSON.parse(document.getElementById("signin-config").textContent);
const button = document.getElementById("signin");
const status = document.getElementById("status");

button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "";
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) {
      throw new Error("This browser does not support passkeys.");
    }
    const optionsResponse = await fetch("/login/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ return_to: config.returnTo }),
    });
    const optionsBody = await optionsResponse.json().catch(() => ({}));
    if (!optionsResponse.ok) {
      throw new Error(optionsBody.error || "Could not start sign-in.");
    }
    const options = optionsBody.options;
    await ensureRpIdUsable(
      options.rpId,
      optionsBody.instanceOrigin || location.origin,
    );
    options.challenge = b64urlToBytes(options.challenge);
    options.allowCredentials = (options.allowCredentials || []).map((item) => ({
      ...item,
      id: b64urlToBytes(item.id),
    }));
    const credential = await navigator.credentials.get({ publicKey: options });
    if (credential == null) throw new Error("No passkey was selected.");
    const response = {
      id: credential.id,
      rawId: bytesToB64url(new Uint8Array(credential.rawId)),
      type: credential.type,
      clientExtensionResults: encoderResults(credential),
      response: {
        clientDataJSON: bytesToB64url(
          new Uint8Array(credential.response.clientDataJSON),
        ),
        authenticatorData: bytesToB64url(
          new Uint8Array(credential.response.authenticatorData),
        ),
        signature: bytesToB64url(new Uint8Array(credential.response.signature)),
        userHandle: credential.response.userHandle
          ? bytesToB64url(new Uint8Array(credential.response.userHandle))
          : undefined,
      },
    };
    const verifyResponse = await fetch("/login/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: optionsBody.id, response }),
    });
    const verifyBody = await verifyResponse.json().catch(() => ({}));
    if (!verifyResponse.ok || !verifyBody.ok) {
      throw new Error(verifyBody.error || "Sign-in failed.");
    }
    location.href = verifyBody.redirect;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    button.disabled = false;
  }
});
`;

const REGISTER_SCRIPT = `${CLIENT_HELPERS}
const form = document.getElementById("register");
const status = document.getElementById("status");

async function generateActorKeys() {
  const rsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const ed25519 = await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  );
  return {
    rsa: await crypto.subtle.exportKey("jwk", rsa.privateKey),
    ed25519: await crypto.subtle.exportKey("jwk", ed25519.privateKey),
  };
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  status.textContent = "";
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) {
      throw new Error("This browser does not support passkeys.");
    }
    const username = document.getElementById("username").value;
    const name = document.getElementById("name").value || null;
    const invitationCode = document.getElementById("invite")?.value || null;
    const optionsResponse = await fetch("/login/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, name, invitationCode }),
    });
    const optionsBody = await optionsResponse.json().catch(() => ({}));
    if (!optionsResponse.ok) {
      throw new Error(optionsBody.error || "Could not start registration.");
    }
    const options = optionsBody.options;
    await ensureRpIdUsable(
      options.rp && options.rp.id,
      optionsBody.instanceOrigin || location.origin,
    );
    options.challenge = b64urlToBytes(options.challenge);
    options.user.id = b64urlToBytes(options.user.id);
    options.excludeCredentials = (options.excludeCredentials || []).map(
      (item) => ({ ...item, id: b64urlToBytes(item.id) }),
    );
    const credential = await navigator.credentials.create({ publicKey: options });
    if (credential == null) throw new Error("Registration was cancelled.");
    const keys = await generateActorKeys();
    const response = {
      id: credential.id,
      rawId: bytesToB64url(new Uint8Array(credential.rawId)),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
      clientExtensionResults: encoderResults(credential),
      response: {
        clientDataJSON: bytesToB64url(
          new Uint8Array(credential.response.clientDataJSON),
        ),
        attestationObject: bytesToB64url(
          new Uint8Array(credential.response.attestationObject),
        ),
        transports: credential.response.getTransports
          ? credential.response.getTransports()
          : [],
      },
    };
    const registerResponse = await fetch("/login/register/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: optionsBody.id, response, name, keys, invitationCode }),
    });
    const registerBody = await registerResponse.json().catch(() => ({}));
    if (!registerResponse.ok || !registerBody.ok) {
      throw new Error(registerBody.error || "Registration failed.");
    }
    location.href = registerBody.redirect || "/";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    button.disabled = false;
  }
});
`;

/** Shared login page for the OAuth and MiAuth consent screens. */
export function renderSignInPage(
  c: Context<AppEnv>,
  appName: string,
  returnTo: string,
) {
  const config = JSON.stringify({ returnTo: safeReturnTo(returnTo) }).replace(
    /</g,
    "\\u003c",
  );
  const nonce = nonceOf(c);
  return c.html(
    layout(
      "Sign in",
      html`<h1>Sign in</h1>
        <p><strong>${appName}</strong> wants to access your account.</p>
        <p>This instance signs in with passkeys only.</p>
        <p><button id="signin" type="button">Sign in with a passkey</button></p>
        <p id="status" role="alert"></p>
        <script type="application/json" id="signin-config" nonce="${nonce}">
          ${raw(config)}
        </script>
        <script nonce="${nonce}">
          ${raw(SIGN_IN_SCRIPT)};
        </script>`,
    ),
  );
}

/**
 * Passkey registration page.
 *
 * WebAuthn requires the page origin to match the RP origin, so the page has to
 * be served by this Worker. Signup is open or closed per instance; the page
 * does not carry a token.
 */
export function renderPasskeyRegistrationPage(c: Context<AppEnv>) {
  const nonce = nonceOf(c);
  const requiresInvitation = c.env.OPEN_REGISTRATIONS !== "true";
  const invitation = c.req.query("invite") ?? "";
  return c.html(
    layout(
      "Register a passkey",
      html`<h1>Register a passkey</h1>
        <p>
          ${
            requiresInvitation
              ? "This instance is invite-only. Enter the invitation code you were given."
              : "Creates a new account and adds its first passkey."
          }
        </p>
        <form id="register">
          <p>
            <label for="username">Account</label><br />
            <input id="username" name="username" required />
          </p>
          ${
            requiresInvitation
              ? html`<p>
                  <label for="invite">Invitation code</label><br />
                  <input
                    id="invite"
                    name="invite"
                    value="${invitation}"
                    autocomplete="off"
                    required
                  />
                </p>`
              : ""
          }
          <p>
            <label for="name">Label</label><br />
            <input id="name" name="name" placeholder="Touch ID" />
          </p>
          <p><button type="submit">Register passkey</button></p>
        </form>
        <p id="status" role="alert"></p>
        <script nonce="${nonce}">
          ${raw(REGISTER_SCRIPT)};
        </script>`,
    ),
  );
}
