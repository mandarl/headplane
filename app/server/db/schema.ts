import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { HostInfo } from "~/types";

export const hostInfo = sqliteTable("host_info", {
  host_id: text("host_id").primaryKey(),
  payload: text("payload", { mode: "json" }).$type<HostInfo>(),
  updated_at: integer("updated_at", { mode: "timestamp" }).$default(() => new Date()),
});

export type HostInfoRecord = typeof hostInfo.$inferSelect;
export type HostInfoInsert = typeof hostInfo.$inferInsert;

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  sub: text("sub").notNull().unique(),
  name: text("name"),
  email: text("email"),
  picture: text("picture"),
  role: text("role").notNull().default("member"),
  headscale_user_id: text("headscale_user_id").unique(),
  created_at: integer("created_at", { mode: "timestamp" }).$default(() => new Date()),
  updated_at: integer("updated_at", { mode: "timestamp" }).$default(() => new Date()),
  last_login_at: integer("last_login_at", { mode: "timestamp" }),

  // Deprecated: kept for migration compatibility, will be removed in 1.0
  caps: integer("caps").notNull().default(0),
});

export type HeadplaneUser = typeof users.$inferSelect;
export type HeadplaneUserInsert = typeof users.$inferInsert;

// Headplane-side override for the (often empty or unhelpful) auto-detected
// description of a service in `HostInfo.Services`. Tailscale's Hostinfo is
// read-only wire data from the client and gets fully overwritten on every
// agent sync, so any user-provided label has to live here instead and get
// layered on top at render time. Keyed by a synthetic id so we can upsert
// with a single `onConflictDoUpdate` like `hostInfo` does below.
export const serviceDescriptionOverrides = sqliteTable("service_description_overrides", {
  id: text("id").primaryKey(), // `${host_id}:${proto}:${port}`
  host_id: text("host_id").notNull(),
  proto: text("proto").notNull(),
  port: integer("port").notNull(),
  description: text("description").notNull(),
  updated_by: text("updated_by"),
  updated_at: integer("updated_at", { mode: "timestamp" }).$default(() => new Date()),
});

export type ServiceDescriptionOverrideRecord = typeof serviceDescriptionOverrides.$inferSelect;
export type ServiceDescriptionOverrideInsert = typeof serviceDescriptionOverrides.$inferInsert;

export const authSessions = sqliteTable("auth_sessions", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'oidc' | 'api_key' | 'passkey'
  user_id: text("user_id"),
  api_key_hash: text("api_key_hash"),
  api_key_display: text("api_key_display"),
  oidc_id_token: text("oidc_id_token"),
  expires_at: integer("expires_at", { mode: "timestamp" }).notNull(),
  created_at: integer("created_at", { mode: "timestamp" }).$default(() => new Date()),
});

export type AuthSessionRecord = typeof authSessions.$inferSelect;
export type AuthSessionInsert = typeof authSessions.$inferInsert;

// WebAuthn credentials registered for passkey login. Each row belongs to a
// headplane user (users.id); the credential itself is identified by the
// base64url credential ID. `transports` is a JSON array of
// AuthenticatorTransport values (e.g. ["hybrid","internal"]).
export const webauthnCredentials = sqliteTable("webauthn_credentials", {
  id: text("id").primaryKey(),
  user_id: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  credential_id: text("credential_id").notNull().unique(),
  public_key: blob("public_key", { mode: "buffer" }).notNull(),
  attestation_type: text("attestation_type").notNull().default("none"),
  transports: text("transports"),
  backup_eligible: integer("backup_eligible", { mode: "boolean" }).notNull().default(false),
  backup_state: integer("backup_state", { mode: "boolean" }).notNull().default(false),
  label: text("label"),
  sign_count: integer("sign_count").notNull().default(0),
  created_at: integer("created_at", { mode: "timestamp" }).$default(() => new Date()),
  updated_at: integer("updated_at", { mode: "timestamp" }).$default(() => new Date()),
  last_used_at: integer("last_used_at", { mode: "timestamp" }),
});

// Warnings on the Machines page that someone marked as fine. The key names the
// warning and what it is about, so a changed situation warns again.
export const dismissedWarnings = sqliteTable("dismissed_warnings", {
  key: text("key").primaryKey(),
  dismissed_by: text("dismissed_by"),
  dismissed_at: integer("dismissed_at", { mode: "timestamp" }).$default(() => new Date()),
});

// TailSocks devices this Headplane is paired with. The token is encrypted with
// a key derived from the cookie secret.
export const managedDevices = sqliteTable("managed_devices", {
  node_key: text("node_key").primaryKey(),
  token: text("token").notNull(),
  device_class: text("device_class").notNull(), // 'owner' | 'guest'
  paired_by: text("paired_by"),
  paired_at: integer("paired_at", { mode: "timestamp" }).$default(() => new Date()),
});

export type WebauthnCredentialRecord = typeof webauthnCredentials.$inferSelect;
export type WebauthnCredentialInsert = typeof webauthnCredentials.$inferInsert;
