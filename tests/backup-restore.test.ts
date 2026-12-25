/**
 * Backup and restore, against a fake zone that behaves like the DNS records API.
 */

import { describe, expect, it } from "vitest";
import type { CloudflareClient } from "../src/cloudflare/client.js";
import {
  handleBackupDNSRecords,
  handleRestoreDNSRecords,
} from "../src/tools/handlers.js";
import { RestoreDNSRecordsSchema } from "../src/tools/schemas.js";

const ZONE_ID = "a".repeat(32);

type Rec = Record<string, unknown>;

function record(overrides: Rec): Rec {
  return {
    id: Math.random().toString(16).slice(2),
    proxiable: false,
    proxied: false,
    ttl: 1,
    meta: {},
    settings: {},
    comment: null,
    tags: [],
    created_on: "2026-01-01T00:00:00Z",
    modified_on: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const RECORDS = [
  record({ type: "A", name: "example.com", content: "192.0.2.1", proxied: true }),
  record({
    type: "CNAME",
    name: "www.example.com",
    content: "example.com",
    settings: { flatten_cname: true, ipv4_only: false },
  }),
  record({
    type: "MX",
    name: "example.com",
    content: "mail.example.com",
    priority: 10,
    ttl: 3600,
    comment: "primary mail",
    tags: ["team:mail"],
  }),
  record({
    type: "CAA",
    name: "example.com",
    content: '0 issue "letsencrypt.org"',
    data: { flags: 0, tag: "issue", value: "letsencrypt.org" },
  }),
  record({
    type: "SRV",
    name: "_sip._tcp.example.com",
    content: "5 5060 sip.example.com",
    priority: 1,
    data: { priority: 1, weight: 5, port: 5060, target: "sip.example.com" },
  }),
];

function fakeZone(initial: Rec[], failOnBatch?: number) {
  const live = [...initial];
  const batches: Rec[][] = [];
  const client = {
    resolveZoneId: async () => ZONE_ID,
    getZone: async () => ({ result: { id: ZONE_ID, name: "example.com" } }),
    listDNSRecords: async (
      _zone: string,
      { page, per_page }: { page: number; per_page: number }
    ) => ({
      result: live.slice((page - 1) * per_page, page * per_page),
      result_info: { page, total_pages: Math.ceil(live.length / per_page) },
    }),
    batchDNSRecords: async (_zone: string, { posts }: { posts: Rec[] }) => {
      if (batches.length + 1 === failOnBatch) throw new Error("boom");
      batches.push(posts);
      live.push(...posts.map(record));
      return { result: { posts } };
    },
  } as unknown as CloudflareClient;
  return { client, live, batches };
}

const parse = (res: { content: Array<{ text: string }> }) =>
  JSON.parse(res.content[0].text);

async function backupOf(records: Rec[]) {
  const { client } = fakeZone(records);
  const { backup } = parse(
    await handleBackupDNSRecords(client, { domain_name: "example.com" })
  );
  return backup;
}

const restoreInput = (records: unknown, dry_run?: boolean) =>
  RestoreDNSRecordsSchema.parse({
    domain_name: "example.com",
    records,
    ...(dry_run !== undefined && { dry_run }),
  });

describe("backup_dns_records", () => {
  it("keeps structured data, tags and the settings that are on", async () => {
    const backup = await backupOf(RECORDS);
    expect(backup.version).toBe("1.1");
    const [a, cname, mx, caa] = backup.zones[0].records;
    expect(caa.data).toEqual({ flags: 0, tag: "issue", value: "letsencrypt.org" });
    expect(mx.tags).toEqual(["team:mail"]);
    expect(cname.settings).toEqual({ flatten_cname: true });
    expect(a).toEqual({
      type: "A",
      name: "example.com",
      content: "192.0.2.1",
      ttl: 1,
      proxied: true,
    });
  });

  it("says so when a zone has more records than a backup may hold", async () => {
    const many = Array.from({ length: 10_050 }, (_, i) =>
      record({ type: "TXT", name: `r${i}.example.com`, content: "x" })
    );
    const { client } = fakeZone(many);
    const result = parse(
      await handleBackupDNSRecords(client, { domain_name: "example.com" })
    );
    expect(result.backup.zones[0].truncated).toBe(true);
    expect(result.message).toMatch(/incomplete/);
  });
});

describe("restore_dns_records", () => {
  it("is a dry run unless told otherwise", async () => {
    const backup = await backupOf(RECORDS);
    const { client, batches } = fakeZone([]);
    const result = parse(
      await handleRestoreDNSRecords(client, restoreInput(backup.zones[0].records))
    );
    expect(result.data.dry_run).toBe(true);
    expect(result.data.to_create).toHaveLength(RECORDS.length);
    expect(batches).toEqual([]);
  });

  it("round-trips a backup, sending structured records through data", async () => {
    const backup = await backupOf(RECORDS);
    const { client, batches } = fakeZone([]);
    await handleRestoreDNSRecords(
      client,
      restoreInput(backup.zones[0].records, false)
    );
    const [a, cname, mx, caa, srv] = batches[0];
    expect(a).toEqual({
      type: "A",
      name: "example.com",
      content: "192.0.2.1",
      ttl: 1,
      proxied: true,
    });
    expect(cname.settings).toEqual({ flatten_cname: true });
    expect(mx).toEqual({
      type: "MX",
      name: "example.com",
      content: "mail.example.com",
      ttl: 3600,
      priority: 10,
      comment: "primary mail",
      tags: ["team:mail"],
    });
    expect(caa.data).toEqual({ flags: 0, tag: "issue", value: "letsencrypt.org" });
    expect(caa).not.toHaveProperty("content");
    expect(srv).not.toHaveProperty("priority");
  });

  it("creates only what is missing", async () => {
    const backup = await backupOf(RECORDS);
    const { client, batches } = fakeZone(RECORDS.slice(1));
    const result = parse(
      await handleRestoreDNSRecords(
        client,
        restoreInput(backup.zones[0].records, false)
      )
    );
    expect(batches.flat().map((r) => r.type)).toEqual(["A"]);
    expect(result.data.already_present).toBe(4);
  });

  it("points out a changed record that stays live next to the restored one", async () => {
    const backup = await backupOf(RECORDS);
    const changed = record({ type: "A", name: "example.com", content: "203.0.113.9" });
    const { client } = fakeZone([changed, ...RECORDS.slice(1)]);
    const result = parse(
      await handleRestoreDNSRecords(client, restoreInput(backup.zones[0].records))
    );
    expect(result.data.also_live).toMatchObject([
      { id: changed.id, content: "203.0.113.9" },
    ]);
    expect(result.message).toMatch(/also_live/);
  });

  it("refuses records of another domain", async () => {
    const { client, batches } = fakeZone([]);
    const result = await handleRestoreDNSRecords(
      client,
      restoreInput([{ type: "A", name: "notexample.com", content: "192.0.2.1" }], false)
    );
    expect(result.isError).toBe(true);
    expect(batches).toEqual([]);
  });

  it("reports structured records from old backups instead of failing", async () => {
    const { client, batches } = fakeZone([]);
    const result = parse(
      await handleRestoreDNSRecords(
        client,
        restoreInput(
          [
            { type: "CAA", name: "example.com", content: '0 issue "ca.example"' },
            { type: "TXT", name: "example.com", content: "hello" },
          ],
          false
        )
      )
    );
    expect(result.data.not_restorable).toMatchObject([{ type: "CAA" }]);
    expect(batches.flat().map((r) => r.type)).toEqual(["TXT"]);
  });

  it("splits big restores into batches and says how far a failed one got", async () => {
    const many = Array.from({ length: 450 }, (_, i) => ({
      type: "TXT",
      name: `r${i}.example.com`,
      content: "x",
    }));
    const good = fakeZone([]);
    await handleRestoreDNSRecords(good.client, restoreInput(many, false));
    expect(good.batches.map((b) => b.length)).toEqual([200, 200, 50]);

    const bad = fakeZone([], 3);
    await expect(
      handleRestoreDNSRecords(bad.client, restoreInput(many, false))
    ).rejects.toThrow(/boom.*400 of 450/);
  });
});
