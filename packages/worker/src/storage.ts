export interface MutationIssue { code: string; path: string; message: string; severity: "error" | "warning" }
export class RevisionConflict extends Error {}
export class IdentityConflict extends Error {}
/** Identifies a confirmed create collision without conflating other identity errors. */
export class CreationCollision extends IdentityConflict {
  constructor(message: string, readonly path: string) { super(message); }
}
export class SnapshotChanged extends Error {}
export class SnapshotNotFound extends Error {}
// Independent of the management protocol. Fresh databases use the same upgrade path.
const STORAGE_SCHEMA = 3;

function upgradeSchema2(sql: SqlStorage) {
  // GUIDs belong to the immutable Episode identity shared by every version.
  sql.exec("ALTER TABLE episodes ADD COLUMN guid_permalink INTEGER NOT NULL DEFAULT 0 CHECK(guid_permalink IN (0,1))");
  sql.exec("UPDATE source_assets SET mime='audio/mpeg' WHERE kind='audio' AND registered_at_ms IS NOT NULL AND mime IS NULL");
  sql.exec(`CREATE TABLE show_transfer (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    state TEXT NOT NULL CHECK(state IN ('normal','forwarding','finishing','stopped')),
    destination TEXT, rule_ref TEXT, pending TEXT CHECK(pending IN ('start','cancel','finish')),
    operation_id TEXT NOT NULL, expected_revision INTEGER NOT NULL,
    withdrawal TEXT CHECK(withdrawal IN ('pending','applied','failed')), last_receipt TEXT
  )`);
  sql.exec("UPDATE schema_meta SET schema_version=? WHERE singleton=1", STORAGE_SCHEMA);
}

export function initializeSchema(storage: DurableObjectStorage): void {
  storage.transactionSync(() => {
    const sql = storage.sql;
    const tables = new Set(sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'"
    ).toArray().map(row => row.name));
    if (tables.size) {
      const version = tables.has("schema_meta") ? sql.exec<{ schema_version: number }>(
        "SELECT schema_version FROM schema_meta WHERE singleton=1"
      ).toArray()[0]?.schema_version : undefined;
      if (version === STORAGE_SCHEMA) return;
      if (version !== 2) throw new Error(`Unsupported storage schema ${version ?? "missing"}. Schema 1 requires a fresh deployment.`);
      return upgradeSchema2(sql);
    }

    sql.exec("CREATE TABLE schema_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), schema_version INTEGER NOT NULL)");
    sql.exec(`CREATE TABLE source_assets (
      object_key TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('audio','cover')), episode_id TEXT,
      size INTEGER NOT NULL, etag TEXT NOT NULL, sha256 TEXT, mime TEXT, duration_ms INTEGER,
      width INTEGER, height INTEGER, color TEXT, alpha INTEGER, logical_name TEXT,
      operation_id TEXT, stored_at_ms INTEGER NOT NULL, registered_at_ms INTEGER,
      state TEXT NOT NULL CHECK(state IN ('present','delete_claimed','deleted','missing')),
      claim_operation_id TEXT,
      CHECK(state NOT IN ('delete_claimed','deleted') OR claim_operation_id IS NOT NULL),
      CHECK(state != 'present' OR claim_operation_id IS NULL)
    )`);
    sql.exec("CREATE INDEX source_assets_claim_idx ON source_assets(claim_operation_id)");
    sql.exec(`CREATE TABLE show_versions (
      revision INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, accepted_at_ms INTEGER NOT NULL,
      publish INTEGER, title TEXT, description TEXT, website TEXT, language TEXT, author TEXT,
      artwork TEXT, explicit INTEGER, timezone TEXT, type TEXT, copyright TEXT, complete INTEGER,
      apple_verification TEXT, admin_name TEXT, admin_email TEXT, has_admin INTEGER NOT NULL,
      has_categories INTEGER NOT NULL, cover_object_key TEXT REFERENCES source_assets(object_key)
    )`);
    sql.exec(`CREATE TABLE show_categories (
      revision INTEGER NOT NULL REFERENCES show_versions(revision), position INTEGER NOT NULL,
      name TEXT NOT NULL, subcategory TEXT, PRIMARY KEY(revision,position)
    )`);
    sql.exec(`CREATE TABLE show_control (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), show_id TEXT UNIQUE NOT NULL,
      revision INTEGER NOT NULL, current_revision INTEGER NOT NULL REFERENCES show_versions(revision),
      published_revision INTEGER REFERENCES show_versions(revision), deleted INTEGER NOT NULL DEFAULT 0,
      delivery_base TEXT NOT NULL, previous_base TEXT, migration_operation_id TEXT, applied_revision INTEGER,
      pending_base TEXT, pending_migration_id TEXT, pending_revision INTEGER,
      last_receipt TEXT, accepted_at_ms INTEGER NOT NULL
    )`);
    sql.exec(`CREATE TABLE episode_versions (
      episode_id TEXT NOT NULL, revision INTEGER NOT NULL, sha256 TEXT NOT NULL, accepted_at_ms INTEGER NOT NULL,
      publish INTEGER, title TEXT, description TEXT, published_at TEXT, timezone TEXT, instant_ms INTEGER,
      website TEXT, explicit INTEGER, episode_number INTEGER, season_number INTEGER, episode_type TEXT,
      audio_object_key TEXT REFERENCES source_assets(object_key), PRIMARY KEY(episode_id,revision)
    )`);
    sql.exec(`CREATE TABLE episodes (
      episode_id TEXT PRIMARY KEY, guid TEXT NOT NULL UNIQUE, current_revision INTEGER NOT NULL,
      published_revision INTEGER, deleted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('draft','unpublished','scheduled','publishing','published','error')),
      FOREIGN KEY(episode_id,current_revision) REFERENCES episode_versions(episode_id,revision),
      FOREIGN KEY(episode_id,published_revision) REFERENCES episode_versions(episode_id,revision)
    )`);
    sql.exec(`CREATE TABLE publication_outcomes (
      target TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('pending','applied','blocked','failed')),
      record_json TEXT NOT NULL
    )`);
    sql.exec("CREATE TABLE delivery_refs (target TEXT PRIMARY KEY, revision INTEGER NOT NULL, object_key TEXT, public_path TEXT NOT NULL)");
    sql.exec("CREATE TABLE source_pins (object_key TEXT NOT NULL, execution_id TEXT NOT NULL, PRIMARY KEY(object_key,execution_id))");
    sql.exec("CREATE TABLE rebuild_media(position INTEGER PRIMARY KEY, object_key TEXT NOT NULL, path TEXT NOT NULL)");
    sql.exec(`CREATE TABLE rebuild (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), hold_id TEXT NOT NULL, phase TEXT NOT NULL,
      attempt_id TEXT, revision INTEGER, evaluation_time_ms INTEGER, expected_count INTEGER,
      verified_count INTEGER NOT NULL DEFAULT 0, confirmed_count INTEGER NOT NULL DEFAULT 0,
      CHECK(verified_count BETWEEN 0 AND expected_count), CHECK(confirmed_count BETWEEN 0 AND verified_count)
    )`);
    sql.exec("INSERT INTO schema_meta VALUES (1,2)");
    upgradeSchema2(sql);
  });
}
