import { Hono } from "hono";

import { misskeyUnknownEndpoint } from "../../api/misskey/errors.ts";
import type { AppEnv } from "../../types.ts";
import { achievementRoutes } from "./achievements.ts";
import { apRoutes } from "./ap.ts";
import { chartRoutes } from "./charts.ts";
import { driveRoutes } from "./drive.ts";
import { emojiRoutes } from "./emojis.ts";
import { federationRoutes } from "./federation.ts";
import { metaRoutes } from "./meta.ts";
import { noteRoutes } from "./notes.ts";
import { registryRoutes } from "./registry.ts";
import { signinRoutes } from "./signin.ts";
import { signupRoutes } from "./signup.ts";
import { socialRoutes } from "./social.ts";
import { userRoutes } from "./users.ts";

/**
 * Misskey-compatible facade.
 *
 * The catch-all must stay last: unknown `/api/*` paths answer with the Misskey
 * error envelope so they never reach the ActivityPub handlers.
 */
export const misskeyRoutes = new Hono<AppEnv>();

misskeyRoutes.route("/", metaRoutes);
misskeyRoutes.route("/", emojiRoutes);
misskeyRoutes.route("/", driveRoutes);
misskeyRoutes.route("/", chartRoutes);
misskeyRoutes.route("/", federationRoutes);
misskeyRoutes.route("/", signinRoutes);
misskeyRoutes.route("/", signupRoutes);
misskeyRoutes.route("/", userRoutes);
misskeyRoutes.route("/", registryRoutes);
misskeyRoutes.route("/", achievementRoutes);
misskeyRoutes.route("/", noteRoutes);
misskeyRoutes.route("/", socialRoutes);
misskeyRoutes.route("/", apRoutes);

misskeyRoutes.all("*", misskeyUnknownEndpoint);
