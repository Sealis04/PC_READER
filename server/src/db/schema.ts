import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Columns shared by every table (spec: id UUID, created_at, updated_at).
const base = {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const osType = pgEnum("os_type", ["windows", "macos"]);
export const deviceStatus = pgEnum("device_status", [
  "in_use",
  "spare",
  "under_repair",
  "for_disposal",
  "disposed",
  "lost",
]);
export const deviceHistoryField = pgEnum("device_history_field", ["inventory_number", "location", "custom_field"]);
export const componentCategory = pgEnum("component_category", [
  "cpu",
  "ram",
  "storage",
  "motherboard",
  "gpu",
  "nic",
  "psu",
]);
export const scanType = pgEnum("scan_type", ["scheduled", "startup", "on_demand", "manual"]);

export const requestType = pgEnum("request_type", ["scan_now", "send_logs", "prompt_details_update"]);
export const requestStatus = pgEnum("request_status", ["pending", "delivered", "done", "failed"]);
export const connectionType = pgEnum("connection_type", ["ethernet", "wifi", "other"]);
export const logLevel = pgEnum("log_level", ["error", "warning", "info"]);
export const unlockMethod = pgEnum("unlock_method", ["hourly_pin", "register", "update_details", "manual_scan", "confirm_details", "reveal_secret", "set_secret", "reveal_recovery_key", "rotate_recovery_key", "server_move", "upload_release", "install_update"]);
export const customFieldType = pgEnum("custom_field_type", ["text", "date", "secret"]);
export const secretAction = pgEnum("secret_action", ["reveal", "set", "clear"]);
export const recoveryKeySource = pgEnum("recovery_key_source", ["seed", "auto", "manual"]);
export const recoveryKeyAction = pgEnum("recovery_key_action", ["reveal", "rotate"]);
export const releasePlatform = pgEnum("release_platform", ["windows"]);
export const downloadLogReason = pgEnum("download_log_reason", [
  "pin_accepted",
  "file_sent",
  "wrong_pin",
  "too_many_attempts",
  "download_locked",
  "no_release",
  "invalid_token",
  "expired_token",
  "release_changed",
]);
export const logCategory = pgEnum("log_category", ["scan", "sync", "signup", "update", "system"]);

export const users = pgTable("users", {
  ...base,
  fullName: text("full_name").notNull(),
  employeeId: text("employee_id").notNull().unique(),
  email: text("email"),
  department: text("department").notNull(),
  position: text("position"),
  phone: text("phone"),
  policyAcknowledgedAt: timestamp("policy_acknowledged_at", { withTimezone: true }),
});

export const devices = pgTable(
  "devices",
  {
    ...base,
    deviceUuid: uuid("device_uuid").notNull().unique(),
    inventoryNumber: text("inventory_number"),
    hostname: text("hostname").notNull(),
    osType: osType("os_type").notNull(),
    deviceType: text("device_type"),
    manufacturer: text("manufacturer"),
    model: text("model"),
    serialNumber: text("serial_number"),
    status: deviceStatus("status").notNull().default("in_use"),
    location: text("location"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    lastFullScanAt: timestamp("last_full_scan_at", { withTimezone: true }),
    // SHA-256 of the device token; null when revoked (forces re-registration).
    tokenHash: text("token_hash"),
    agentVersion: text("agent_version"),
    // True while the agent's events stream is open. connection_id names that stream, so a stream
    // that closes after a newer one opened does not flip the device offline.
    online: boolean("online").notNull().default(false),
    connectionId: uuid("connection_id"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    // The recovery key version this PC acknowledged holding (null: unknown, e.g. set up before M7).
    recoveryKeyVersion: integer("recovery_key_version"),
    recoveryKeyAckedAt: timestamp("recovery_key_acked_at", { withTimezone: true }),
    // M8: which app holds the stream ("desktop", null for the CLI or a pre-0.3 desktop app) and its OS
    // ("windows" / "darwin"), from the events query. Desktop updates go to desktop + windows only.
    agentClient: text("agent_client"),
    agentOs: text("agent_os"),
  },
  (t) => [
    uniqueIndex("devices_token_hash_idx").on(t.tokenHash),
    index("devices_last_seen_idx").on(t.lastSeenAt),
    // Inventory numbers are unique regardless of case ("ia-2026-00001" is "IA-2026-00001").
    uniqueIndex("devices_inventory_number_lower_idx").on(sql`lower(${t.inventoryNumber})`),
    index("devices_status_idx").on(t.status),
  ],
);

// Append-only: one row per device status change (changed_by is null until the dashboard has staff login).
export const statusHistory = pgTable(
  "status_history",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    oldStatus: deviceStatus("old_status").notNull(),
    newStatus: deviceStatus("new_status").notNull(),
    changedBy: text("changed_by"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason"),
  },
  (t) => [index("status_history_device_idx").on(t.deviceId, t.changedAt)],
);

// IT-defined extra fields, the same set for every device. Archived fields are hidden but their values
// are kept; fields are never deleted.
export const customFields = pgTable(
  "custom_fields",
  {
    ...base,
    name: text("name").notNull(),
    type: customFieldType("type").notNull(),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("custom_fields_position_idx").on(t.position)],
);

// One value per device and field. text_value / date_value (YYYY-MM-DD) for text and date fields; a
// secret is only ever stored as AES-256-GCM ciphertext + nonce (see lib/secrets-crypto.ts).
export const deviceFieldValues = pgTable(
  "device_field_values",
  {
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id),
    textValue: text("text_value"),
    dateValue: text("date_value"),
    secretCiphertext: bytea("secret_ciphertext"),
    secretNonce: bytea("secret_nonce"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("device_field_values_device_field_idx").on(t.deviceId, t.fieldId), index("device_field_values_field_idx").on(t.fieldId)],
);

// Append-only: every reveal / set / clear of a secret value, successful or not. Never the value.
export const secretAccessLog = pgTable(
  "secret_access_log",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id),
    action: secretAction("action").notNull(),
    success: boolean("success").notNull(),
    clientIp: text("client_ip"),
    accessedAt: timestamp("accessed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("secret_access_log_device_idx").on(t.deviceId, t.accessedAt)],
);

// Append-only: one row per change of a device's inventory number or location (null = not set).
export const deviceFieldHistory = pgTable(
  "device_field_history",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    field: deviceHistoryField("field").notNull(),
    // Set when field = custom_field (which custom field changed). Secret changes carry no values.
    customFieldId: uuid("custom_field_id").references(() => customFields.id),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    changedBy: text("changed_by"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason"),
  },
  (t) => [index("device_field_history_device_idx").on(t.deviceId, t.changedAt)],
);

// Highest generated (or typed, pattern-matching) inventory number per year. Only ever raised, so a
// number is never issued twice.

// Single row (id = 1): this server's agency branding and inventory number prefix. Created lazily with
// the defaults; the migration that introduced it sets the prefix to IA when IA-YYYY-NNNNN numbers exist.
export const appSettings = pgTable("app_settings", {
  id: integer("id").primaryKey().default(1),
  agencyName: text("agency_name").notNull().default("PC_READER"),
  inventoryPrefix: text("inventory_prefix").notNull().default("INV"),
  logo: bytea("logo"),
  logoContentType: text("logo_content_type"),
  logoUpdatedAt: timestamp("logo_updated_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const inventoryCounters = pgTable("inventory_counters", {
  year: integer("year").primaryKey(),
  lastValue: integer("last_value").notNull(),
});

export const components = pgTable(
  "components",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    category: componentCategory("category").notNull(),
    // Stable identity within a device across scans (serial, MAC or slot based).
    matchKey: text("match_key").notNull(),
    manufacturer: text("manufacturer"),
    model: text("model"),
    serialNumber: text("serial_number"),
    capacityBytes: bigint("capacity_bytes", { mode: "number" }),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    inventoryNumber: text("inventory_number").unique(),
    isIntegrated: boolean("is_integrated").notNull().default(false),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    index("components_device_idx").on(t.deviceId),
    uniqueIndex("components_active_match_idx")
      .on(t.deviceId, t.matchKey)
      .where(sql`${t.removedAt} is null`),
  ],
);

export const assignments = pgTable(
  "assignments",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    startAt: timestamp("start_at", { withTimezone: true }).notNull().defaultNow(),
    endAt: timestamp("end_at", { withTimezone: true }),
    // Staff member for dashboard changes; "self-registration" when set by the agent.
    assignedBy: text("assigned_by").notNull(),
    notes: text("notes"),
  },
  (t) => [
    index("assignments_device_idx").on(t.deviceId),
    uniqueIndex("assignments_one_open_idx").on(t.deviceId).where(sql`${t.endAt} is null`),
  ],
);

export const scans = pgTable(
  "scans",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    scanUuid: uuid("scan_uuid").notNull().unique(),
    scanType: scanType("scan_type").notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    payload: jsonb("payload").notNull(),
    schemaVersion: integer("schema_version").notNull(),
  },
  (t) => [index("scans_device_collected_idx").on(t.deviceId, t.collectedAt)],
);

// A dashboard request for a PC (scan now, send logs, ask the user to confirm details).
export const deviceRequests = pgTable(
  "device_requests",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    type: requestType("type").notNull(),
    status: requestStatus("status").notNull().default("pending"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    scanId: uuid("scan_id").references(() => scans.id, { onDelete: "set null" }),
    message: text("message"),
    // Null until the dashboard has staff login.
    requestedBy: text("requested_by"),
  },
  (t) => [
    index("device_requests_device_idx").on(t.deviceId, t.createdAt),
    // One open (pending or delivered) request per type per device.
    uniqueIndex("device_requests_open_idx")
      .on(t.deviceId, t.type)
      .where(sql`${t.status} in ('pending', 'delivered')`),
  ],
);

// Append-only: one row per network snapshot the agent sent.
export const networkLogs = pgTable(
  "network_logs",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    ipAddresses: text("ip_addresses").array().notNull(),
    macAddresses: text("mac_addresses").array().notNull(),
    gateway: text("gateway"),
    dnsServers: text("dns_servers").array().notNull(),
    connectionType: connectionType("connection_type").notNull(),
    ssid: text("ssid"),
    online: boolean("online").notNull().default(true),
  },
  (t) => [index("network_logs_device_collected_idx").on(t.deviceId, t.collectedAt)],
);

// Entries the agent uploaded from its local log; (device_id, local_entry_id) ignores duplicate uploads.
export const deviceLogs = pgTable(
  "device_logs",
  {
    ...base,
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    localEntryId: bigint("local_entry_id", { mode: "number" }).notNull(),
    loggedAt: timestamp("logged_at", { withTimezone: true }).notNull(),
    level: logLevel("level").notNull(),
    category: logCategory("category").notNull(),
    message: text("message").notNull(),
  },
  (t) => [
    uniqueIndex("device_logs_entry_idx").on(t.deviceId, t.localEntryId),
    index("device_logs_device_logged_idx").on(t.deviceId, t.loggedAt),
  ],
);

// The single row behind the hourly IT PIN: the HMAC secret (unused when IT_PIN_SECRET is set) and the
// generation that "Change now" bumps. Never sent to a PC.
export const itPinState = pgTable("it_pin_state", {
  id: integer("id").primaryKey().default(1),
  secret: text("secret").notNull(),
  generation: integer("generation").notNull().default(0),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Append-only: one row per IT PIN a PC checked with the server (Settings unlock, signup, Update my
// details, manual scan). Signup has no device yet: device_id is null and client_ip is the limiter key.
export const settingsUnlockAttempts = pgTable(
  "settings_unlock_attempts",
  {
    ...base,
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    clientIp: text("client_ip"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
    success: boolean("success").notNull(),
    method: unlockMethod("method").notNull().default("hourly_pin"),
  },
  (t) => [
    index("settings_unlock_attempts_device_idx").on(t.deviceId, t.attemptedAt),
    index("settings_unlock_attempts_ip_idx").on(t.clientIp, t.attemptedAt),
  ],
);

// The recovery key (the enrollment key since M7): one row per version, the newest is current and the only
// one that registers PCs. The key is stored only as AES-256-GCM ciphertext (SECRETS_KEY, context
// "recovery-key:<version>"); verify_hash is SHA-256 of the normalized key for the registration check;
// pc_hash is the salted PBKDF2 hash pushed to PCs. Read and written only through lib/recovery-key.ts.
export const recoveryKeys = pgTable("recovery_keys", {
  version: serial("version").primaryKey(),
  ciphertext: bytea("ciphertext").notNull(),
  nonce: bytea("nonce").notNull(),
  verifyHash: text("verify_hash").notNull(),
  pcHash: jsonb("pc_hash").notNull(),
  source: recoveryKeySource("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
});

// Append-only: every reveal (dashboard Settings or a device page) and every rotation, successful or not.
// Never the key. device_id is set when the reveal was for a device's version.
export const recoveryKeyAccessLog = pgTable(
  "recovery_key_access_log",
  {
    ...base,
    action: recoveryKeyAction("action").notNull(),
    version: integer("version"),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
    success: boolean("success").notNull(),
    clientIp: text("client_ip"),
    accessedAt: timestamp("accessed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recovery_key_access_log_accessed_idx").on(t.accessedAt)],
);

// A server move IT started on the dashboard: PCs are told to switch to url while it is active
// (ended_at null). At most one is active; a new one or "Cancel move" ends the previous one.
export const serverMoves = pgTable("server_moves", {
  ...base,
  url: text("url").notNull(),
  clientIp: text("client_ip"),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

// Append-only: what each PC reported for a move (moved, or not moved with a reason).
export const serverMoveResults = pgTable(
  "server_move_results",
  {
    ...base,
    moveId: uuid("move_id")
      .notNull()
      .references(() => serverMoves.id),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    moved: boolean("moved").notNull(),
    reason: text("reason"),
  },
  (t) => [index("server_move_results_move_idx").on(t.moveId, t.deviceId, t.createdAt)],
);

// M8: Windows desktop app releases IT uploaded on /updates. Append-only (never deleted or edited); the
// highest version is current. Read and written only through lib/releases.ts. The bytes live in
// app_release_files so lists never load them.
export const appReleases = pgTable("app_releases", {
  ...base,
  version: text("version").notNull().unique(),
  platform: releasePlatform("platform").notNull().default("windows"),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  filename: text("filename").notNull(),
  clientIp: text("client_ip"),
});

export const appReleaseFiles = pgTable("app_release_files", {
  releaseId: uuid("release_id")
    .primaryKey()
    .references(() => appReleases.id),
  bytes: bytea("bytes").notNull(),
});

// The single row behind the download PIN of the public /download page (separate from the IT PIN):
// HMAC secret, the generation "New PIN now" bumps, and the step (1, 8 or 24 hours) chosen on /updates.
export const downloadPinState = pgTable("download_pin_state", {
  id: integer("id").primaryKey().default(1),
  secret: text("secret").notNull(),
  generation: integer("generation").notNull().default(0),
  stepHours: integer("step_hours").notNull().default(1),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Append-only: every PIN try and file fetch on the public download page, successful or not. Never the
// PIN or the token. client_ip is the rate-limit key.
export const installerDownloadLog = pgTable(
  "installer_download_log",
  {
    ...base,
    releaseId: uuid("release_id").references(() => appReleases.id),
    success: boolean("success").notNull(),
    reason: downloadLogReason("reason").notNull(),
    clientIp: text("client_ip"),
  },
  (t) => [index("installer_download_log_ip_idx").on(t.clientIp, t.createdAt), index("installer_download_log_reason_idx").on(t.reason, t.createdAt)],
);

export type Device = typeof devices.$inferSelect;
export type Component = typeof components.$inferSelect;
export type NewComponent = typeof components.$inferInsert;
export type DeviceRequest = typeof deviceRequests.$inferSelect;
export type NetworkLog = typeof networkLogs.$inferSelect;
export type DeviceLog = typeof deviceLogs.$inferSelect;
export type SettingsUnlockAttempt = typeof settingsUnlockAttempts.$inferSelect;
export type CustomField = typeof customFields.$inferSelect;
export type SecretAccessLogRow = typeof secretAccessLog.$inferSelect;
export type RecoveryKeyRow = typeof recoveryKeys.$inferSelect;
export type ServerMove = typeof serverMoves.$inferSelect;
export type AppRelease = typeof appReleases.$inferSelect;
export type InstallerDownloadLogRow = typeof installerDownloadLog.$inferSelect;
