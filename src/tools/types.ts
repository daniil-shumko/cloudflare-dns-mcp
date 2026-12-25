/**
 * Types specific to MCP tools (backup structures, etc.)
 */

import type { DNSRecordSettings } from "../cloudflare/types.js";

export interface DNSRecordBackup {
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  priority?: number;
  comment?: string | null;
  /** Structured record data (CAA, SRV, HTTPS, ...), whose content is read-only. */
  data?: Record<string, unknown>;
  tags?: string[];
  /** Only the settings that are switched on (e.g. flatten_cname). */
  settings?: DNSRecordSettings;
}

export interface ZoneBackup {
  zone_id: string;
  zone_name: string;
  records: DNSRecordBackup[];
  record_count: number;
  /** Set when the zone has more records than one backup may hold. */
  truncated?: true;
}

export interface FullBackup {
  /** 1.1 added data, tags and settings to each record. */
  version: "1.1";
  created_at: string;
  backup_type: "single_zone" | "all_zones";
  zones: ZoneBackup[];
  total_zones: number;
  total_records: number;
  /** Set when the account has more zones than one backup may hold. */
  zones_truncated?: true;
}

/**
 * Safety limits for pagination to prevent infinite loops
 */
export const PAGINATION_LIMITS = {
  /** Maximum pages to fetch when listing zones */
  MAX_ZONE_PAGES: 100,
  /** Maximum pages to fetch when listing DNS records per zone */
  MAX_RECORD_PAGES: 100,
  /** Maximum total zones to backup in a single operation */
  MAX_ZONES_BACKUP: 500,
  /** Maximum total records to backup per zone */
  MAX_RECORDS_PER_ZONE: 10000,
  /** Records per batch call: the Free plan's limit (paid plans allow 3,500) */
  MAX_BATCH_RECORDS: 200,
} as const;
