import { assertEquals } from "@std/assert";
import { homedir } from "node:os";
import { join } from "node:path";
import { getContactsSourcesPath } from "../mod.ts";

const withEnv = (value: string | undefined, fn: () => void) => {
  const previous = Deno.env.get("IMESSAGE_CONTACTS_DIR");
  if (value === undefined) Deno.env.delete("IMESSAGE_CONTACTS_DIR");
  else Deno.env.set("IMESSAGE_CONTACTS_DIR", value);
  try {
    fn();
  } finally {
    if (previous === undefined) Deno.env.delete("IMESSAGE_CONTACTS_DIR");
    else Deno.env.set("IMESSAGE_CONTACTS_DIR", previous);
  }
};

const DEFAULT = join(
  homedir(),
  "Library",
  "Application Support",
  "AddressBook",
  "Sources",
);

Deno.test("getContactsSourcesPath defaults to the AddressBook Sources dir", () => {
  withEnv(undefined, () => assertEquals(getContactsSourcesPath(), DEFAULT));
});

Deno.test("getContactsSourcesPath ignores an empty IMESSAGE_CONTACTS_DIR", () => {
  withEnv("", () => assertEquals(getContactsSourcesPath(), DEFAULT));
  withEnv("  ", () => assertEquals(getContactsSourcesPath(), DEFAULT));
});

Deno.test("getContactsSourcesPath honours IMESSAGE_CONTACTS_DIR", () => {
  withEnv(
    "/tmp/contacts/Sources",
    () => assertEquals(getContactsSourcesPath(), "/tmp/contacts/Sources"),
  );
  withEnv(
    " ~/contacts/Sources ",
    () =>
      assertEquals(
        getContactsSourcesPath(),
        join(homedir(), "contacts", "Sources"),
      ),
  );
});
