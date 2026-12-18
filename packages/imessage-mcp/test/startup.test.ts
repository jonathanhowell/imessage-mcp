import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Database } from "@db/sqlite";
import { join } from "node:path";
import { createFixtureHome } from "../../imessage/test/fixtures.ts";
import { connect, MOD_PATH, SERVER_FLAGS, serverEnv } from "./harness.ts";

const TOOLS = [
  "get_chats",
  "get_handles",
  "get_messages_from_chat",
  "get_recent_messages",
  "search_contacts",
  "search_messages",
];

Deno.test("handshake succeeds and tools report db_unavailable when chat.db cannot be opened", async () => {
  const { home, dbPath } = await createFixtureHome();
  // An unreadable file reproduces what a missing Full Disk Access grant does:
  // the file exists but SQLite cannot open it (SqliteError 14).
  await Deno.chmod(dbPath, 0o000);
  const server = await connect({ HOME: home });
  try {
    const { tools } = await server.client.listTools();
    for (const name of TOOLS) {
      assert(tools.some((t) => t.name === name), `missing tool ${name}`);
    }

    const result = await server.call("search_messages", { query: "x" });
    assert(result.isError);
    assertEquals(result.json.status, "db_unavailable");
    assertEquals(result.json.path, dbPath);
    assertStringIncludes(result.json.message, `cannot open ${dbPath}`);
    assertStringIncludes(result.json.message, "SqliteError 14");
    assertStringIncludes(result.json.message, "Full Disk Access");
    assertStringIncludes(result.json.message, Deno.execPath());

    // Still alive and answering after the failure.
    const again = await server.call("get_handles");
    assertEquals(again.json.status, "db_unavailable");
  } finally {
    await server.close();
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("a missing chat.db is reported as not existing", async () => {
  const home = await Deno.makeTempDir();
  const server = await connect({ HOME: home });
  try {
    const result = await server.call("get_chats");
    assertEquals(result.json.status, "db_unavailable");
    assertStringIncludes(result.json.message, "does not exist");
  } finally {
    await server.close();
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("contacts failure does not take down message tools", async () => {
  const { home } = await createFixtureHome([
    { guid: "m1", text: "hello", handle: "+15550001" },
  ]);
  // No AddressBook directory at all.
  const server = await connect({ HOME: home });
  try {
    const contacts = await server.call("search_contacts", {
      firstName: "Ann",
    });
    assert(contacts.isError);
    assertEquals(contacts.json.status, "contacts_unavailable");
    assertStringIncludes(
      contacts.json.message,
      join(home, "Library", "Application Support", "AddressBook", "Sources"),
    );

    const handles = await server.call("get_handles");
    assert(!handles.isError);
    assertEquals(handles.json.data[0].id, "+15550001");
  } finally {
    await server.close();
    await Deno.remove(home, { recursive: true });
  }
});

/** Writes a minimal AddressBook database (rollback-journal mode). */
const writeAddressBook = (
  path: string,
  contacts: { first: string; last: string; phone: string }[],
) => {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE ZABCDRECORD (
      Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT,
      ZORGANIZATION TEXT, ZNICKNAME TEXT
    );
    CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
    CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT);
  `);
  contacts.forEach(({ first, last, phone }, i) => {
    db.exec(
      "INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME) VALUES (?, ?, ?)",
      i + 1,
      first,
      last,
    );
    db.exec(
      "INSERT INTO ZABCDPHONENUMBER (ZOWNER, ZFULLNUMBER) VALUES (?, ?)",
      i + 1,
      phone,
    );
  });
  db.close();
};

Deno.test("IMESSAGE_CONTACTS_DIR is read when the AddressBook is absent, and a replaced file is picked up", async () => {
  const { home } = await createFixtureHome();
  const contactsDir = await Deno.makeTempDir();
  const sources = join(contactsDir, "Sources");
  const dbPath = join(sources, "ABC-123", "AddressBook-v22.abcddb");
  await Deno.mkdir(join(sources, "ABC-123"), { recursive: true });
  writeAddressBook(dbPath, [
    { first: "Ann", last: "Lee", phone: "(555) 000-1111" },
  ]);
  const server = await connect({ HOME: home, IMESSAGE_CONTACTS_DIR: sources });
  try {
    const first = await server.call("search_contacts", { firstName: "Ann" });
    assert(!first.isError, first.text);
    assertEquals(first.json.data, [{ name: "Ann Lee", phone: "+15550001111" }]);

    // Snapshots are refreshed by writing a new file and renaming it over the
    // old one; the next call must read the new file, not the old inode.
    const next = `${dbPath}.tmp`;
    writeAddressBook(next, [
      { first: "Ann", last: "Park", phone: "+15550002222" },
    ]);
    await Deno.rename(next, dbPath);
    const second = await server.call("search_contacts", { firstName: "Ann" });
    assertEquals(second.json.data, [
      { name: "Ann Park", phone: "+15550002222" },
    ]);

    // Read-only: nothing is created next to the snapshot.
    const names = [];
    for await (const e of Deno.readDir(join(sources, "ABC-123"))) {
      names.push(e.name);
    }
    assertEquals(names, ["AddressBook-v22.abcddb"]);
  } finally {
    await server.close();
    await Deno.remove(home, { recursive: true });
    await Deno.remove(contactsDir, { recursive: true });
  }
});

Deno.test("server exits cleanly when stdin closes", async () => {
  const home = await Deno.makeTempDir();
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "--quiet", ...SERVER_FLAGS, MOD_PATH],
    env: serverEnv({ HOME: home }),
    stdin: "piped",
    stdout: "null",
    stderr: "null",
  }).spawn();
  try {
    await child.stdin.close();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
    const status = await child.status;
    clearTimeout(timeout);
    assertEquals(status.code, 0);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});
