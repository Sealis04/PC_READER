// Shared agent API contract: JSON Schemas plus compiled validators and TypeScript types.
import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import scanPayloadSchema from "./scan-payload.v1.schema.json";
import registerRequestSchema from "./agent-api/register.request.schema.json";
import registerResponseSchema from "./agent-api/register.response.schema.json";
import userRequestSchema from "./agent-api/user.request.schema.json";
import scansRequestSchema from "./agent-api/scans.request.schema.json";
import scansResponseSchema from "./agent-api/scans.response.schema.json";
import networkSnapshotSchema from "./agent-api/network-snapshot.schema.json";
import networkRequestSchema from "./agent-api/network.request.schema.json";
import eventsRequestSchema from "./agent-api/events.request.schema.json";
import eventsMessageSchema from "./agent-api/events.message.schema.json";
import logsRequestSchema from "./agent-api/logs.request.schema.json";
import logsResponseSchema from "./agent-api/logs.response.schema.json";
import settingsUnlockRequestSchema from "./agent-api/settings-unlock.request.schema.json";
import settingsUnlockResponseSchema from "./agent-api/settings-unlock.response.schema.json";
import brandingResponseSchema from "./agent-api/branding.response.schema.json";
import requestCompleteSchema from "./agent-api/request-complete.request.schema.json";
import requestCompleteResponseSchema from "./agent-api/request-complete.response.schema.json";
import secretHashSchema from "./agent-api/secret-hash.schema.json";
import recoveryKeyAckRequestSchema from "./agent-api/recovery-key-ack.request.schema.json";
import okResponseSchema from "./agent-api/ok.response.schema.json";
import meResponseSchema from "./agent-api/me.response.schema.json";
import moveResultRequestSchema from "./agent-api/move-result.request.schema.json";
import updateDownloadRequestSchema from "./agent-api/update-download.request.schema.json";
import addressProofRequestSchema from "./agent-api/address-proof.request.schema.json";
import addressProofResponseSchema from "./agent-api/address-proof.response.schema.json";

export const schemas = {
  scanPayload: scanPayloadSchema,
  registerRequest: registerRequestSchema,
  registerResponse: registerResponseSchema,
  userRequest: userRequestSchema,
  scansRequest: scansRequestSchema,
  scansResponse: scansResponseSchema,
  networkSnapshot: networkSnapshotSchema,
  networkRequest: networkRequestSchema,
  eventsRequest: eventsRequestSchema,
  eventsMessage: eventsMessageSchema,
  logsRequest: logsRequestSchema,
  logsResponse: logsResponseSchema,
  requestComplete: requestCompleteSchema,
  requestCompleteResponse: requestCompleteResponseSchema,
  settingsUnlockRequest: settingsUnlockRequestSchema,
  settingsUnlockResponse: settingsUnlockResponseSchema,
  brandingResponse: brandingResponseSchema,
  secretHash: secretHashSchema,
  recoveryKeyAckRequest: recoveryKeyAckRequestSchema,
  okResponse: okResponseSchema,
  meResponse: meResponseSchema,
  moveResultRequest: moveResultRequestSchema,
  updateDownloadRequest: updateDownloadRequestSchema,
  addressProofRequest: addressProofRequestSchema,
  addressProofResponse: addressProofResponseSchema,
};

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
ajv.addSchema(scanPayloadSchema);
ajv.addSchema(networkSnapshotSchema);
ajv.addSchema(secretHashSchema);

export const validateScanPayload = ajv.compile<ScanPayload>(scanPayloadSchema);
export const validateRegisterRequest = ajv.compile<RegisterRequest>(registerRequestSchema);
export const validateRegisterResponse = ajv.compile<RegisterResponse>(registerResponseSchema);
export const validateUserRequest = ajv.compile<UserRequest>(userRequestSchema);
export const validateScansRequest = ajv.compile<ScansRequest>(scansRequestSchema);
export const validateScansResponse = ajv.compile<ScansResponse>(scansResponseSchema);

export const validateNetworkSnapshot = ajv.compile<NetworkSnapshot>(networkSnapshotSchema);
export const validateNetworkRequest = ajv.compile<NetworkSnapshot>(networkRequestSchema);
export const validateEventsRequest = ajv.compile<EventsQuery>(eventsRequestSchema);
export const validateEventsMessage = ajv.compile<EventsMessage>(eventsMessageSchema);
export const validateLogsRequest = ajv.compile<LogsRequest>(logsRequestSchema);
export const validateLogsResponse = ajv.compile<LogsResponse>(logsResponseSchema);
export const validateRequestComplete = ajv.compile<RequestCompleteRequest>(requestCompleteSchema);

export const validateSettingsUnlockRequest = ajv.compile<SettingsUnlockRequest>(settingsUnlockRequestSchema);
export const validateSettingsUnlockResponse = ajv.compile<SettingsUnlockResponse>(settingsUnlockResponseSchema);

export const validateBrandingResponse = ajv.compile<BrandingResponse>(brandingResponseSchema);

export const validateRequestCompleteResponse = ajv.compile<RequestCompleteResponse>(requestCompleteResponseSchema);

export const validateSecretHash = ajv.getSchema<SecretHash>(secretHashSchema.$id)!;
export const validateRecoveryKeyAckRequest = ajv.compile<RecoveryKeyAckRequest>(recoveryKeyAckRequestSchema);
export const validateOkResponse = ajv.compile<OkResponse>(okResponseSchema);
export const validateMeResponse = ajv.compile<MeResponse>(meResponseSchema);
export const validateMoveResultRequest = ajv.compile<MoveResultRequest>(moveResultRequestSchema);
export const validateUpdateDownloadRequest = ajv.compile<UpdateDownloadRequest>(updateDownloadRequestSchema);
export const validateAddressProofRequest = ajv.compile<AddressProofRequest>(addressProofRequestSchema);
export const validateAddressProofResponse = ajv.compile<AddressProofResponse>(addressProofResponseSchema);

export type ValidationIssue = { path: string; message: string };

export function formatErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  return (errors ?? []).map((e) => ({ path: e.instancePath || "/", message: e.message ?? "invalid" }));
}

export type OsType = "windows" | "macos";
export type ScanType = "scheduled" | "startup" | "on_demand" | "manual";

export interface ScanPayload {
  schema_version: 1;
  os_type: OsType;
  agent_version: string;
  system: {
    manufacturer: string | null;
    model: string | null;
    serial_number: string | null;
    hardware_uuid: string | null;
    hostname: string;
    os_name: string | null;
    os_version: string | null;
    os_build: string | null;
    firmware_version: string | null;
    chip_name: string | null;
  };
  cpus: Array<{
    manufacturer: string | null;
    model: string | null;
    cores: number | null;
    threads: number | null;
    base_speed_mhz: number | null;
    is_integrated: boolean;
  }>;
  memory: {
    total_bytes: number | null;
    is_integrated: boolean;
    modules: Array<{
      slot: string | null;
      manufacturer: string | null;
      size_bytes: number | null;
      speed_mhz: number | null;
      part_number: string | null;
      serial_number: string | null;
    }> | null;
  };
  storage: Array<{
    model: string | null;
    serial_number: string | null;
    size_bytes: number | null;
    media_type: "ssd" | "hdd" | "unknown" | null;
    bus_type: string | null;
    is_internal: boolean | null;
    is_integrated: boolean;
  }>;
  volumes: Array<{
    mount_point: string;
    label: string | null;
    filesystem: string | null;
    size_bytes: number | null;
    free_bytes: number | null;
  }>;
  motherboard: { manufacturer: string | null; product: string | null; serial_number: string | null } | null;
  gpus: Array<{ name: string | null; memory_bytes: number | null; driver_version: string | null; is_integrated: boolean }>;
  network: {
    adapters: Array<{
      name: string;
      mac_address: string | null;
      type: "ethernet" | "wifi" | "other";
      is_physical: boolean;
      ip_addresses: string[];
      gateway: string | null;
      dns_servers: string[];
      dhcp_enabled: boolean | null;
    }>;
    wifi_ssid: string | null;
  };
}

export interface UserDetails {
  full_name: string;
  employee_id: string;
  email: string | null;
  department: string;
  position: string | null;
  phone: string | null;
}

// IT's approval for a details save: the hourly PIN, or the approval code of a "confirm details" request.
export interface ConfirmApproval {
  request_id: string;
  approval: string;
}

export interface UserRequest extends UserDetails {
  it_pin?: string;
  confirm?: ConfirmApproval;
  // Where the PC is, typed on the PC; omitted = unchanged.
  location?: string;
}

// PUT /api/agent/user 200: the details as stored, plus the device's current location.
export interface UserResponse extends UserDetails {
  location: string | null;
}

export interface RegisterRequest {
  enrollment_key: string;
  it_pin: string;
  device_uuid: string;
  os_type: OsType;
  hostname: string;
  hardware_summary: { manufacturer: string | null; model: string | null; serial_number: string | null };
  location?: string;
  user: {
    full_name: string;
    employee_id: string;
    email: string | null;
    department: string;
    position: string | null;
    phone: string | null;
    policy_acknowledged: true;
  };
}

export interface RegisterResponse {
  device_id: string;
  device_token: string;
  checkin_interval_seconds: number;
}

export interface ScansRequest {
  scan_uuid: string;
  scan_type: ScanType;
  collected_at: string;
  it_pin?: string;
  payload: ScanPayload;
}

export interface ScansResponse {
  scan_id: string;
}

export type ConnectionType = "ethernet" | "wifi" | "other";

export interface NetworkSnapshot {
  collected_at: string;
  ip_addresses: string[];
  mac_addresses: string[];
  gateway: string | null;
  dns_servers: string[];
  connection_type: ConnectionType;
  ssid: string | null;
}

export type RequestType = "scan_now" | "send_logs" | "prompt_details_update";

export interface EventsQuery {
  agent_version: string;
  // M8: sent only by the desktop app.
  client?: "desktop";
  os?: "windows" | "darwin";
}

export interface PendingRequest {
  id: string;
  type: RequestType;
  created_at: string;
  // prompt_details_update only.
  approval?: string;
}

// A salted PBKDF2-SHA256 hash in the PC's config.json format (recovery key, never the key itself).
export interface SecretHash {
  algorithm: "pbkdf2-sha256";
  iterations: number;
  salt: string;
  hash: string;
}

export interface RecoveryKeyEvent {
  version: number;
  hash: SecretHash;
}

export interface ServerMovedEvent {
  move_id: string;
  url: string;
}

// M8: the current Windows desktop release, sent to desktop apps that are behind it.
export interface UpdateAvailableEvent {
  version: string;
  size: number;
  sha256: string;
}

export interface UpdateDownloadRequest {
  version: string;
  pin: string;
}

export type EventsMessage =
  | { event: "hello"; data: { heartbeat_seconds: number } }
  | { event: "request"; data: PendingRequest }
  | { event: "recovery_key"; data: RecoveryKeyEvent }
  | { event: "server_moved"; data: ServerMovedEvent }
  | { event: "update_available"; data: UpdateAvailableEvent };

export interface RecoveryKeyAckRequest {
  version: number;
}

export interface OkResponse {
  ok: true;
}

export interface MeResponse {
  device_id: string;
  location?: string | null;
}

// Offline address change: a PC that cannot reach its server asks a new address to prove it holds this
// device's token hash before the PC sends its token there (see address-proof.response).
export interface AddressProofRequest {
  device_id: string;
  nonce: string;
}

export interface AddressProofResponse {
  proof: string;
}

export const ADDRESS_PROOF_LABEL = "pcreader-address-proof:v1";

export type MoveFailureReason = "unreachable" | "unknown_device" | "different_device" | "invalid_url";

export interface MoveResultRequest {
  move_id: string;
  moved: boolean;
  reason?: MoveFailureReason;
}

export const MAX_LOG_BATCH = 500;

export type LogLevel = "error" | "warning" | "info";
export type LogCategory = "scan" | "sync" | "signup" | "update" | "system";

export interface LogEntry {
  local_entry_id: number;
  logged_at: string;
  level: LogLevel;
  category: LogCategory;
  message: string;
}

export interface LogsRequest {
  entries: LogEntry[];
}

export interface LogsResponse {
  received_ids: number[];
}

export interface RequestCompleteRequest {
  result: "done" | "failed";
  scan_id?: string;
  message?: string;
}

export interface RequestCompleteResponse {
  id: string;
  status: "done" | "failed";
}

export interface SettingsUnlockRequest {
  pin: string;
}

export interface BrandingResponse {
  name: string;
  logo_url: string | null;
}

export interface SettingsUnlockResponse {
  ok: true;
}
