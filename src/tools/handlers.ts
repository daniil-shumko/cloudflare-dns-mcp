/**
 * MCP Tool handler implementations
 */

import { CloudflareClient } from "../cloudflare/client.js";
import type {
  CreateDNSRecordInput,
  DNSRecord,
  DNSRecordSettings,
  DNSRecordType,
  Zone,
  ZoneSummary,
  DNSRecordSummary,
} from "../cloudflare/types.js";
import { formatSuccess } from "../utils/errors.js";
import { DNS_RECORD_TYPES } from "./schemas.js";
import type {
  AddZoneInput,
  ListZonesInput,
  GetZoneInput,
  ListDNSRecordsInput,
  GetDNSRecordInput,
  CreateDNSRecordToolInput,
  UpdateDNSRecordToolInput,
  DeleteDNSRecordInput,
  FindDNSRecordsInput,
  BackupDNSRecordsInput,
  RestoreDNSRecordsInput,
} from "./schemas.js";
import type { DNSRecordBackup, ZoneBackup, FullBackup } from "./types.js";
import { PAGINATION_LIMITS } from "./types.js";

// ==================== Helper Functions ====================

/** Runtime guard for backups: only record types create_dns_record can restore. */
const RESTORABLE_RECORD_TYPES: ReadonlySet<string> = new Set(DNS_RECORD_TYPES);

/** The settings that are switched on, or undefined when none are. */
function enabledSettings(
  settings: DNSRecordSettings | null | undefined
): DNSRecordSettings | undefined {
  const enabled = Object.entries(settings ?? {}).filter(([, on]) => on === true);
  return enabled.length > 0 ? Object.fromEntries(enabled) : undefined;
}

function summarizeZone(
  zone: Pick<
    Zone,
    "id" | "name" | "status" | "name_servers" | "plan" | "created_on" | "modified_on"
  >
): ZoneSummary {
  return {
    id: zone.id,
    name: zone.name,
    status: zone.status,
    name_servers: zone.name_servers,
    // plan is deprecated in the API and may disappear from responses
    plan: zone.plan?.name ?? null,
    created_on: zone.created_on,
    modified_on: zone.modified_on,
  };
}

function summarizeDNSRecord(record: {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
  priority?: number;
  comment?: string | null;
  created_on: string;
  modified_on: string;
}): DNSRecordSummary {
  return {
    id: record.id,
    type: record.type as DNSRecordType,
    name: record.name,
    content: record.content,
    proxied: record.proxied,
    ttl: record.ttl === 1 ? "auto" : record.ttl,
    ...(record.priority !== undefined && { priority: record.priority }),
    comment: record.comment,
    created_on: record.created_on,
    modified_on: record.modified_on,
  };
}

// ==================== Tool Response Type ====================

export interface ToolResponse {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

/**
 * A result carrying the same JSON both as text (for every client) and as
 * structuredContent (validated by the SDK against the tool's outputSchema).
 */
function structuredResult(result: object): ToolResponse {
  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: result as Record<string, unknown>,
  };
}

// ==================== Tool Handlers ====================

export async function handleAddZone(
  cloudflare: CloudflareClient,
  input: AddZoneInput
): Promise<ToolResponse> {
  const response = await cloudflare.createZone(input.name, input.account_id, {
    type: input.type,
  });

  const zone = response.result;
  const result = formatSuccess(
    summarizeZone(zone),
    `Successfully added zone "${input.name}". Update your domain's nameservers to: ${zone.name_servers.join(", ")}`
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

export async function handleListZones(
  cloudflare: CloudflareClient,
  input: ListZonesInput
): Promise<ToolResponse> {
  const response = await cloudflare.listZones({
    page: input.page,
    per_page: input.per_page,
    name: input.name,
    status: input.status,
  });

  const zones = response.result.map(summarizeZone);
  const result = formatSuccess(
    {
      zones,
      pagination: response.result_info
        ? {
            page: response.result_info.page,
            per_page: response.result_info.per_page,
            total_pages: response.result_info.total_pages,
            total_count: response.result_info.total_count,
          }
        : undefined,
    },
    `Found ${zones.length} zone(s)`
  );

  return structuredResult(result);
}

export async function handleGetZoneDetails(
  cloudflare: CloudflareClient,
  input: GetZoneInput
): Promise<ToolResponse> {
  let zoneId: string;

  if (input.zone_id) {
    zoneId = input.zone_id;
  } else {
    zoneId = await cloudflare.resolveZoneId(input.domain_name!);
  }

  const response = await cloudflare.getZone(zoneId);
  const zone = response.result;

  const result = formatSuccess({
    id: zone.id,
    name: zone.name,
    status: zone.status,
    paused: zone.paused,
    type: zone.type,
    name_servers: zone.name_servers,
    original_name_servers: zone.original_name_servers,
    plan: zone.plan
      ? {
          name: zone.plan.name ?? null,
          price: zone.plan.price,
          currency: zone.plan.currency,
        }
      : null,
    account: zone.account,
    created_on: zone.created_on,
    modified_on: zone.modified_on,
    activated_on: zone.activated_on,
  });

  return structuredResult(result);
}

export async function handleListDNSRecords(
  cloudflare: CloudflareClient,
  input: ListDNSRecordsInput
): Promise<ToolResponse> {
  let zoneId: string;

  if (input.zone_id) {
    zoneId = input.zone_id;
  } else {
    zoneId = await cloudflare.resolveZoneId(input.domain_name!);
  }

  const response = await cloudflare.listDNSRecords(zoneId, {
    type: input.type,
    name: input.name,
    page: input.page,
    per_page: input.per_page,
  });

  const records = response.result.map(summarizeDNSRecord);
  const result = formatSuccess(
    {
      zone_id: zoneId,
      records,
      pagination: response.result_info
        ? {
            page: response.result_info.page,
            per_page: response.result_info.per_page,
            total_pages: response.result_info.total_pages,
            total_count: response.result_info.total_count,
          }
        : undefined,
    },
    `Found ${records.length} DNS record(s)`
  );

  return structuredResult(result);
}

export async function handleGetDNSRecord(
  cloudflare: CloudflareClient,
  input: GetDNSRecordInput
): Promise<ToolResponse> {
  const response = await cloudflare.getDNSRecord(input.zone_id, input.record_id);

  const result = formatSuccess(summarizeDNSRecord(response.result));

  return structuredResult(result);
}

export async function handleCreateDNSRecord(
  cloudflare: CloudflareClient,
  input: CreateDNSRecordToolInput
): Promise<ToolResponse> {
  let zoneId: string;

  if (input.zone_id) {
    zoneId = input.zone_id;
  } else {
    zoneId = await cloudflare.resolveZoneId(input.domain_name!);
  }

  const response = await cloudflare.createDNSRecord(zoneId, {
    type: input.type as DNSRecordType,
    name: input.name,
    content: input.content,
    ttl: input.ttl,
    proxied: input.proxied,
    priority: input.priority,
    comment: input.comment,
    tags: input.tags,
    data: input.data,
  });

  const result = formatSuccess(
    summarizeDNSRecord(response.result),
    `Successfully created ${input.type} record for ${input.name}`
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

/** Record types Cloudflare can proxy (orange cloud). */
const PROXIABLE_TYPES: ReadonlySet<string> = new Set(["A", "AAAA", "CNAME"]);
/** Record types that take a top-level `priority`. */
const PRIORITY_TYPES: ReadonlySet<string> = new Set(["MX", "URI"]);

function validationErrorResponse(details: string): ToolResponse {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: true,
            code: "VALIDATION_ERROR",
            message: "Invalid input parameters",
            details,
          },
          null,
          2
        ),
      },
    ],
    isError: true,
  };
}

export async function handleUpdateDNSRecord(
  cloudflare: CloudflareClient,
  input: UpdateDNSRecordToolInput
): Promise<ToolResponse> {

  // Cloudflare no longer supports changing a record's type in place
  // (PATCH/PUT, end-of-life 2026-06-30). A type change is applied as an
  // atomic batch delete + create instead, which gives the record a new ID.
  if (input.type !== undefined) {
    const existing = (
      await cloudflare.getDNSRecord(input.zone_id, input.record_id)
    ).result;

    if (input.type !== existing.type) {
      return replaceDNSRecordWithNewType(cloudflare, input, existing);
    }
  }

  const updateData: Record<string, unknown> = {};
  if (input.name !== undefined) updateData.name = input.name;
  if (input.content !== undefined) updateData.content = input.content;
  if (input.ttl !== undefined) updateData.ttl = input.ttl;
  if (input.proxied !== undefined) updateData.proxied = input.proxied;
  if (input.priority !== undefined) updateData.priority = input.priority;
  if (input.comment !== undefined) updateData.comment = input.comment;
  if (input.tags !== undefined) updateData.tags = input.tags;
  if (input.data !== undefined) updateData.data = input.data;

  const response = await cloudflare.updateDNSRecord(
    input.zone_id,
    input.record_id,
    updateData
  );

  const result = formatSuccess(
    summarizeDNSRecord(response.result),
    `Successfully updated DNS record ${input.record_id}`
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

async function replaceDNSRecordWithNewType(
  cloudflare: CloudflareClient,
  input: UpdateDNSRecordToolInput,
  existing: DNSRecord
): Promise<ToolResponse> {
  const newType = input.type as DNSRecordType;

  // The old content is almost never valid for a different type (an IPv4
  // address is not a valid AAAA or CNAME target), so require it explicitly.
  if (input.content === undefined && input.data === undefined) {
    return validationErrorResponse(
      `Changing the record type from ${existing.type} to ${newType} requires new content (or data for structured records).`
    );
  }

  // Carry over the type-independent fields; type-specific ones (proxied,
  // priority) only when the new type supports them.
  const newRecord: CreateDNSRecordInput = {
    type: newType,
    name: input.name ?? existing.name,
    ttl: input.ttl ?? existing.ttl,
    ...(input.content !== undefined && { content: input.content }),
    ...(input.data !== undefined && { data: input.data }),
  };
  if (PROXIABLE_TYPES.has(newType)) {
    newRecord.proxied = input.proxied ?? existing.proxied;
  } else if (input.proxied !== undefined) {
    newRecord.proxied = input.proxied;
  }
  const priority =
    input.priority ??
    (PRIORITY_TYPES.has(newType) ? existing.priority : undefined);
  if (priority !== undefined) newRecord.priority = priority;
  const comment = input.comment ?? existing.comment;
  if (comment) newRecord.comment = comment;
  const tags = input.tags ?? existing.tags;
  if (tags && tags.length > 0) newRecord.tags = tags;

  const response = await cloudflare.batchDNSRecords(input.zone_id, {
    deletes: [{ id: existing.id }],
    posts: [newRecord],
  });

  const created = response.result.posts?.[0];
  if (!created) {
    throw new Error(
      "Cloudflare accepted the batch but returned no created record; check the zone with find_dns_records."
    );
  }

  const result = formatSuccess(
    { ...summarizeDNSRecord(created), replaced_record_id: existing.id },
    `Changed record type from ${existing.type} to ${newType} by replacing record ${existing.id} with ${created.id} (Cloudflare does not allow in-place type changes; the record ID has changed)`
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

export async function handleDeleteDNSRecord(
  cloudflare: CloudflareClient,
  input: DeleteDNSRecordInput
): Promise<ToolResponse> {

  // Get record details before deletion for confirmation message
  let recordInfo = "";
  try {
    const recordResponse = await cloudflare.getDNSRecord(
      input.zone_id,
      input.record_id
    );
    const record = recordResponse.result;
    recordInfo = ` (${record.type} ${record.name} -> ${record.content})`;
  } catch {
    // Ignore if we can't get record details
  }

  await cloudflare.deleteDNSRecord(input.zone_id, input.record_id);

  const result = formatSuccess(
    { deleted_id: input.record_id },
    `Successfully deleted DNS record${recordInfo}`
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

export async function handleFindDNSRecords(
  cloudflare: CloudflareClient,
  input: FindDNSRecordsInput
): Promise<ToolResponse> {
  let zoneId: string;

  if (input.zone_id) {
    zoneId = input.zone_id;
  } else {
    zoneId = await cloudflare.resolveZoneId(input.domain_name!);
  }

  const records = await cloudflare.findDNSRecordsByName(
    zoneId,
    input.record_name,
    input.type
  );

  const summarizedRecords = records.map(summarizeDNSRecord);
  const result = formatSuccess(
    {
      zone_id: zoneId,
      search_name: input.record_name,
      search_type: input.type || "all",
      records: summarizedRecords,
    },
    `Found ${records.length} matching record(s) for "${input.record_name}"`
  );

  return structuredResult(result);
}

export async function handleBackupDNSRecords(
  cloudflare: CloudflareClient,
  input: BackupDNSRecordsInput
): Promise<ToolResponse> {
  const zonesToBackup: Array<{ id: string; name: string }> = [];
  let zonesTruncated = false;

  // Determine which zones to backup
  if (input.zone_id) {
    // Backup single zone by ID
    const zoneResponse = await cloudflare.getZone(input.zone_id);
    zonesToBackup.push({
      id: zoneResponse.result.id,
      name: zoneResponse.result.name,
    });
  } else if (input.domain_name) {
    // Backup single zone by name
    const zoneId = await cloudflare.resolveZoneId(input.domain_name);
    const zoneResponse = await cloudflare.getZone(zoneId);
    zonesToBackup.push({
      id: zoneResponse.result.id,
      name: zoneResponse.result.name,
    });
  } else {
    // Backup ALL zones with safety limit
    let page = 1;
    let hasMore = true;
    while (hasMore && page <= PAGINATION_LIMITS.MAX_ZONE_PAGES) {
      const zonesResponse = await cloudflare.listZones({
        page,
        per_page: 50,
      });
      for (const zone of zonesResponse.result) {
        if (zonesToBackup.length >= PAGINATION_LIMITS.MAX_ZONES_BACKUP) {
          zonesTruncated = true;
          break;
        }
        zonesToBackup.push({ id: zone.id, name: zone.name });
      }
      const morePages =
        zonesResponse.result_info !== undefined &&
        page < zonesResponse.result_info.total_pages;
      if (
        morePages &&
        zonesToBackup.length >= PAGINATION_LIMITS.MAX_ZONES_BACKUP
      ) {
        zonesTruncated = true;
      }
      if (morePages && !zonesTruncated) {
        page++;
      } else {
        hasMore = false;
      }
    }
  }

  // Backup records for each zone
  const zoneBackups: ZoneBackup[] = [];
  let totalRecords = 0;

  for (const zone of zonesToBackup) {
    const records: DNSRecordBackup[] = [];
    let page = 1;
    let hasMore = true;
    let truncated = false;

    while (hasMore) {
      const recordsResponse = await cloudflare.listDNSRecords(zone.id, {
        page,
        per_page: 100,
      });

      for (const record of recordsResponse.result) {
        // Skip record types the tools cannot restore via create_dns_record
        // (e.g. a system-managed SOA surfaced on some zone setups, or types
        // newer than this server) — the compile-time enum cannot filter what
        // the live API actually returns.
        if (!RESTORABLE_RECORD_TYPES.has(record.type)) continue;
        if (records.length >= PAGINATION_LIMITS.MAX_RECORDS_PER_ZONE) {
          truncated = true;
          break;
        }

        const backupRecord: DNSRecordBackup = {
          type: record.type,
          name: record.name,
          content: record.content,
          ttl: record.ttl,
          proxied: record.proxied,
        };

        if (record.priority !== undefined) {
          backupRecord.priority = record.priority;
        }
        if (record.comment) {
          backupRecord.comment = record.comment;
        }
        if (record.data && Object.keys(record.data).length > 0) {
          backupRecord.data = record.data as Record<string, unknown>;
        }
        if (record.tags?.length) {
          backupRecord.tags = record.tags;
        }
        const settings = enabledSettings(record.settings);
        if (settings) {
          backupRecord.settings = settings;
        }

        records.push(backupRecord);
      }

      const morePages =
        recordsResponse.result_info !== undefined &&
        page < recordsResponse.result_info.total_pages;
      if (
        morePages &&
        (page >= PAGINATION_LIMITS.MAX_RECORD_PAGES ||
          records.length >= PAGINATION_LIMITS.MAX_RECORDS_PER_ZONE)
      ) {
        truncated = true;
      }
      if (morePages && !truncated) {
        page++;
      } else {
        hasMore = false;
      }
    }

    zoneBackups.push({
      zone_id: zone.id,
      zone_name: zone.name,
      records,
      record_count: records.length,
      ...(truncated && { truncated: true as const }),
    });
    totalRecords += records.length;
  }

  const backup: FullBackup = {
    version: "1.1",
    created_at: new Date().toISOString(),
    backup_type:
      input.zone_id || input.domain_name ? "single_zone" : "all_zones",
    zones: zoneBackups,
    total_zones: zoneBackups.length,
    total_records: totalRecords,
    ...(zonesTruncated && { zones_truncated: true as const }),
  };

  const incomplete = zonesTruncated || zoneBackups.some((z) => z.truncated);
  const message =
    (backup.backup_type === "single_zone"
      ? `Backed up ${totalRecords} DNS record(s) from ${zoneBackups[0]?.zone_name}`
      : `Backed up ${totalRecords} DNS record(s) from ${zoneBackups.length} zone(s)`) +
    (incomplete ? ". WARNING: the backup is incomplete (size limit reached)" : "");

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            success: true,
            message,
            backup,
          },
          null,
          2
        ),
      },
    ],
  };
}

type RestorableRecord = RestoreDNSRecordsInput["records"][number];

/** DNS names compare case-insensitively and without the trailing dot. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\.$/, "");
}

/** JSON with sorted keys, so equal objects always give equal strings. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : 1
          )
        )
      : v
  );
}

/** Records with the same key are the same record as far as a restore goes. */
function recordKey(record: {
  type: string;
  name: string;
  content?: string | null;
  priority?: number | null;
  data?: object | null;
}): string {
  const value =
    record.content ?? (record.data ? stableJson(record.data) : "");
  return JSON.stringify([
    record.type,
    normalizeName(record.name),
    HOSTNAME_CONTENT_TYPES.has(record.type) ? normalizeName(value) : value,
    PRIORITY_TYPES.has(record.type) ? (record.priority ?? null) : null,
  ]);
}

/** Types whose content is a host name, compared like record names. */
const HOSTNAME_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "CNAME",
  "MX",
  "NS",
  "PTR",
]);

/** Types created from `content`; every other type needs `data`. */
const CONTENT_TYPES: ReadonlySet<string> = new Set([
  "A",
  "AAAA",
  "CNAME",
  "MX",
  "NS",
  "OPENPGPKEY",
  "PTR",
  "TXT",
]);

function whyNotRestorable(record: RestorableRecord): string | undefined {
  if (record.data && Object.keys(record.data).length > 0) return undefined;
  if (!CONTENT_TYPES.has(record.type)) {
    return "The backup has no structured data for this record (backups from version 2.0.1 and older leave it out). Recreate it with create_dns_record.";
  }
  return record.content ? undefined : "The backup has no content for this record.";
}

function toCreateInput(record: RestorableRecord): CreateDNSRecordInput {
  // Structured records are written through `data`: their content is read-only.
  const structured = record.data && Object.keys(record.data).length > 0;
  const settings = enabledSettings(record.settings);
  return {
    type: record.type,
    name: record.name,
    ttl: record.ttl,
    ...(structured
      ? { data: record.data! }
      : { content: record.content ?? undefined }),
    ...(PROXIABLE_TYPES.has(record.type) && { proxied: record.proxied }),
    ...(PRIORITY_TYPES.has(record.type) &&
      typeof record.priority === "number" && { priority: record.priority }),
    ...(record.comment && { comment: record.comment }),
    ...(record.tags?.length && { tags: record.tags }),
    ...(settings && { settings }),
  };
}

export async function handleRestoreDNSRecords(
  cloudflare: CloudflareClient,
  input: RestoreDNSRecordsInput
): Promise<ToolResponse> {
  const zoneId =
    input.zone_id ?? (await cloudflare.resolveZoneId(input.domain_name!));
  const zoneName = normalizeName((await cloudflare.getZone(zoneId)).result.name);

  // Cloudflare appends the zone name to names outside the zone, so restoring
  // another domain's backup would silently create a.com.b.com records.
  const foreign = input.records.filter((record) => {
    const name = normalizeName(record.name);
    return name !== zoneName && !name.endsWith(`.${zoneName}`);
  });
  if (foreign.length > 0) {
    return validationErrorResponse(
      `${foreign.length} record(s) do not belong to ${zoneName} (e.g. ${foreign[0].name}). Restore each zone of a backup into its own domain, with full record names.`
    );
  }

  const existing: DNSRecord[] = [];
  for (let page = 1; ; page++) {
    const response = await cloudflare.listDNSRecords(zoneId, {
      page,
      per_page: 100,
    });
    existing.push(...response.result);
    if (page >= (response.result_info?.total_pages ?? 1)) break;
  }

  const seen = new Set(existing.map(recordKey));
  const missing: RestorableRecord[] = [];
  const notRestorable: Array<{ type: string; name: string; reason: string }> = [];
  let alreadyPresent = 0;
  for (const record of input.records) {
    const key = recordKey(record);
    if (seen.has(key)) {
      alreadyPresent++;
      continue;
    }
    seen.add(key);
    const reason = whyNotRestorable(record);
    if (reason) {
      notRestorable.push({ type: record.type, name: record.name, reason });
    } else {
      missing.push(record);
    }
  }

  // Records at a restored name and type that the backup does not have: usually
  // the changed value the restore is meant to undo, which stays live next to
  // the restored one until someone deletes it.
  const nameAndType = (r: { type: string; name: string }) =>
    `${r.type} ${normalizeName(r.name)}`;
  const restoredNames = new Set(missing.map(nameAndType));
  const backupKeys = new Set(input.records.map(recordKey));
  const alsoLive = existing
    .filter(
      (record) =>
        restoredNames.has(nameAndType(record)) &&
        !backupKeys.has(recordKey(record))
    )
    .map(summarizeDNSRecord);

  const records = missing.map(toCreateInput);
  let created = 0;
  if (!input.dry_run) {
    for (let i = 0; i < records.length; i += PAGINATION_LIMITS.MAX_BATCH_RECORDS) {
      const posts = records.slice(i, i + PAGINATION_LIMITS.MAX_BATCH_RECORDS);
      try {
        await cloudflare.batchDNSRecords(zoneId, { posts });
      } catch (error) {
        // Each batch is all-or-nothing; earlier ones are already live.
        if (error instanceof Error && created > 0) {
          error.message += ` (${created} of ${records.length} records were already created; running the restore again continues from there)`;
        }
        throw error;
      }
      created += posts.length;
    }
  }

  const result = formatSuccess(
    {
      zone_id: zoneId,
      zone_name: zoneName,
      dry_run: input.dry_run,
      [input.dry_run ? "to_create" : "created"]: records,
      already_present: alreadyPresent,
      ...(notRestorable.length > 0 && { not_restorable: notRestorable }),
      ...(alsoLive.length > 0 && { also_live: alsoLive }),
    },
    (input.dry_run
      ? `Dry run: ${records.length} record(s) would be created in ${zoneName}, ${alreadyPresent} already exist. Call again with dry_run=false to apply.`
      : `Restored ${created} record(s) to ${zoneName}, ${alreadyPresent} already existed.`) +
      (notRestorable.length > 0
        ? ` ${notRestorable.length} record(s) cannot be restored from this backup (see not_restorable).`
        : "") +
      (alsoLive.length > 0
        ? ` ${alsoLive.length} other record(s) on the same names are not in the backup and stay live (see also_live); delete them if the backup should win.`
        : "")
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}
