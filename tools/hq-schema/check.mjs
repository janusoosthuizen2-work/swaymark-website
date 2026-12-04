import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const app = await read("hq/app.js");
// Read the actual module registry without starting the browser app or signing in.
const registry = app.match(/^const\s+F\s*=\s*(\{[\s\S]*?^\})\s*;/m);
assert.ok(registry, "Could not locate the HQ record registry F in hq/app.js");
const appKinds = Object.keys(runInNewContext("(" + registry[1] + ")")).sort();
assert.ok(appKinds.length > 0, "The HQ registry is empty");

const baseSchema = await read("app/database.sql");
const directory = "hq/migrations/";
const files = await readdir(new URL(directory, root));
const migrations = files.filter((file) => file.endsWith(".sql")).sort();
assert.ok(migrations.length > 0, "No HQ migrations found");

const owner = "00000000-0000-4000-8000-000000000001";
async function checkSetup(upgrade) {
  const db = await PGlite.create("memory://");
  try {
    // Provide just the Supabase Auth objects required by the real base schema.
    await db.exec(`
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
    `);
    await db.exec(baseSchema);
    await db.query("INSERT INTO auth.users (id) VALUES ($1)", [owner]);
    let legacyRow;
    if (upgrade) {
      const result = await db.query(
        "INSERT INTO public.swaymark_items (owner_id, kind, payload) " +
        "VALUES ($1, 'clients', $2) RETURNING *",
        [owner, JSON.stringify({ name: "CI fixture" })]
      );
      legacyRow = result.rows[0];
    }

    for (const file of migrations) {
      await db.exec(await read(directory + file));
    }
    if (upgrade) {
      const result = await db.query("SELECT * FROM public.swaymark_items WHERE id = $1", [legacyRow.id]);
      assert.deepEqual(result.rows, [legacyRow], "The migration changed the existing record");
    }

    for (const table of ["swaymark_push_keys", "swaymark_push_tokens", "swaymark_push_devices"]) {
      const {rows} = await db.query("select relrowsecurity, has_table_privilege('anon',oid,'select') a, has_table_privilege('authenticated',oid,'select') b, has_table_privilege('service_role',oid,'select') s from pg_class where relname=$1", [table]);
      assert.deepEqual(rows, [{relrowsecurity:true, a:false, b:false, s:true}]);
    }

    const { rows } = await db.query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint " +
      "WHERE conrelid = 'public.swaymark_items'::regclass " +
      "AND conname = 'swaymark_items_kind_check' AND contype = 'c' AND convalidated"
    );
    assert.equal(rows.length, 1, "Expected a validated HQ kind constraint");
    const databaseKinds = Array.from(rows[0].definition.matchAll(/'([^']+)'::text/g), (m) => m[1]).sort();
    assert.deepEqual(databaseKinds, appKinds, "Database kinds differ from the HQ registry");

    const insert = "INSERT INTO public.swaymark_items (owner_id, kind) VALUES ($1, $2)";
    for (const kind of appKinds) {
      await db.query(insert, [owner, kind]);
    }
    await assert.rejects(db.query(insert, [owner, "__unknown_kind__"]), {
      code: "23514", constraint: "swaymark_items_kind_check"
    });
    console.log("PASS", upgrade ? "Legacy upgrade" : "Fresh HQ setup", "-", appKinds.length, "record types");
  } finally {
    await db.close();
  }
}

await checkSetup(false);
await checkSetup(true);
