import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type Migration = {
  version: number;
  name: string;
  statements: string[];
};

const migrations: Migration[] = [
  {
    version: 1,
    name: "create_packages",
    statements: [
      `CREATE TABLE packages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        carrier TEXT NOT NULL,
        tracking_number TEXT NOT NULL DEFAULT '',
        tracking_url TEXT NOT NULL,
        delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0, 1)),
        added_at INTEGER NOT NULL
      )`,
      "CREATE INDEX packages_delivery_order ON packages(delivered, added_at DESC)",
    ],
  },
  {
    version: 2,
    name: "add_expected_delivery_date",
    statements: ["ALTER TABLE packages ADD COLUMN expected_delivery_date TEXT"],
  },
  {
    version: 3,
    name: "create_filament_rolls",
    statements: [
      `CREATE TABLE filament_rolls (
        id TEXT PRIMARY KEY,
        name TEXT,
        material TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '',
        initial_weight REAL NOT NULL CHECK (initial_weight > 0),
        remaining_weight REAL NOT NULL CHECK (remaining_weight >= 0),
        low_threshold REAL NOT NULL DEFAULT 100 CHECK (low_threshold >= 0),
        low_alert_dismissed INTEGER NOT NULL DEFAULT 0 CHECK (low_alert_dismissed IN (0, 1)),
        added_at INTEGER NOT NULL
      )`,
      "CREATE INDEX filament_rolls_material ON filament_rolls(material, added_at DESC)",
    ],
  },
  {
    version: 4,
    name: "add_package_tracking",
    statements: [
      `CREATE TABLE package_tracking (
        package_id TEXT PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE,
        status_code TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        estimated_delivery_start TEXT,
        estimated_delivery_end TEXT,
        last_updated_at TEXT,
        last_checked_at INTEGER NOT NULL,
        complete INTEGER NOT NULL DEFAULT 0 CHECK (complete IN (0, 1)),
        error TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        response_json TEXT NOT NULL DEFAULT '{}'
      )`,
      `CREATE TABLE package_tracking_events (
        package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL DEFAULT '',
        code TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        location_json TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (package_id, event_id)
      )`,
      "CREATE INDEX package_tracking_due ON package_tracking(complete, last_checked_at)",
      "CREATE INDEX package_tracking_events_time ON package_tracking_events(package_id, occurred_at DESC)",
    ],
  },
  {
    version: 5,
    name: "create_amazon_price_watches",
    statements: [
      `CREATE TABLE amazon_watches (
        id TEXT PRIMARY KEY,
        asin TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        target_cents INTEGER NOT NULL CHECK (target_cents > 0),
        price_cents INTEGER,
        currency TEXT NOT NULL DEFAULT 'USD',
        checked_at INTEGER,
        error TEXT,
        alerted INTEGER NOT NULL DEFAULT 0 CHECK (alerted IN (0, 1)),
        alert_active INTEGER NOT NULL DEFAULT 0 CHECK (alert_active IN (0, 1)),
        added_at INTEGER NOT NULL
      )`,
      `CREATE TABLE push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        subscription_json TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 6,
    name: "create_file_drops",
    statements: [
      `CREATE TABLE drop_folders (
        id TEXT PRIMARY KEY,
        name TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      "CREATE INDEX drop_folders_updated ON drop_folders(updated_at)",
      `CREATE TABLE drop_files (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL REFERENCES drop_folders(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        received INTEGER NOT NULL DEFAULT 0 CHECK (received >= 0 AND received <= size),
        mime_type TEXT NOT NULL DEFAULT '',
        last_modified INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (folder_id, name)
      )`,
      "CREATE INDEX drop_files_folder ON drop_files(folder_id, created_at)",
    ],
  },
];

export function migrateDatabase(database: Database, availableMigrations = migrations) {
  database.run(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`
  );

  for (const migration of availableMigrations) {
    database.run("BEGIN IMMEDIATE");
    try {
      const applied = database
        .query<{ version: number }, [number]>(
          "SELECT version FROM schema_migrations WHERE version = ?"
        )
        .get(migration.version);
      if (applied) {
        database.run("COMMIT");
        continue;
      }

      for (const statement of migration.statements) database.run(statement);
      database.run("INSERT INTO schema_migrations (version, name) VALUES (?, ?)", [
        migration.version,
        migration.name,
      ]);
      database.run("COMMIT");
    } catch (error) {
      database.run("ROLLBACK");
      throw error;
    }
  }
}

export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode = WAL");
  database.run("PRAGMA foreign_keys = ON");
  database.run("PRAGMA busy_timeout = 5000");
  migrateDatabase(database);
  return database;
}

const databasePath = resolve(process.env.OMNI_DATABASE_PATH ?? "data/omni.sqlite");

export const db = openDatabase(databasePath);
