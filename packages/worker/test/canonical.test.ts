import { expect, test } from "vitest";
import { canonicalToml, parseMetadata, sha256Text } from "@castloop/domain";

test("Worker exports the same canonical bytes as Bun", async () => {
  const source = 'categories=[]\nadmin={}\nschema_version=1\nid="s-01234567"\npublish=false\ntitle="番組"';
  const toml = canonicalToml(parseMetadata(source, { show_id: "s-01234567" }));
  expect(await sha256Text(toml)).toBe("9a77db6e8671cd7ee0686f31d34c3c1c7a9d0400377e16dc797e151b9c138131");
});
