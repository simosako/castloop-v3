import { expect, test } from "bun:test";
import { canonicalToml, MAX_TOML_BYTES, parseMetadata, publicationText, publicationValue, resolveRelease, sha256Text } from "../src";

const target = { show_id: "s-01234567" };
const source = 'title="番組"\npublish=false\nid="s-01234567"\nschema_version=1\nadmin={}\ncategories=[]';

test("canonical metadata preserves presence and has a stable cross-runtime digest", async () => {
  const value = parseMetadata(source, target);
  const encoded = canonicalToml(value);
  expect(await sha256Text(encoded)).toBe("9a77db6e8671cd7ee0686f31d34c3c1c7a9d0400377e16dc797e151b9c138131");
  expect(canonicalToml(parseMetadata("# note\n" + encoded, target))).toBe(encoded);
  expect(canonicalToml({ ...value, publish: undefined })).not.toBe(encoded);
  const categories = [{ name: "Music", subcategory: "" }, { name: "Arts" }];
  expect(parseMetadata(canonicalToml({ ...value, categories }), target)).toEqual({ ...value, categories });
  expect(() => parseMetadata(source, { show_id: "s-12345678" })).toThrow();
  expect(() => parseMetadata(source + "\nunknown=true", target)).toThrow();
});

test("enforce both submitted and regenerated UTF-8 limits", () => {
  const draft = 'schema_version=1\nid="s-01234567"\ntitle="あ"';
  const exact = draft + " ".repeat(MAX_TOML_BYTES - Buffer.byteLength(draft));
  expect(parseMetadata(exact, target)).toHaveProperty("title", "あ");
  expect(() => parseMetadata(exact + " ", target)).toThrow("256 KiB");
  const compact = draft.replace("あ", "a".repeat(MAX_TOML_BYTES - Buffer.byteLength(draft) + 3));
  expect(() => canonicalToml(parseMetadata(compact, target))).toThrow("256 KiB");
});

test("SQL datetime round trip distinguishes repeated hours and preserves accepted instants", () => {
  const time = "2026-11-01T01:30:00.123456789";
  const zone = "America/New_York";
  const input = (suffix: string) => ({ published_at: publicationValue(time + suffix) });
  for (const suffix of ["", "-04:00", "-05:00"]) expect(publicationText(input(suffix).published_at)).toBe(time + suffix);
  expect(() => resolveRelease(input(""), zone)).toThrow("Ambiguous");
  const first = resolveRelease(input("-04:00"), zone);
  const previous = { ...first, ...input("-04:00") };
  expect(resolveRelease(input("-04:00"), "Asia/Tokyo", previous)).toEqual(first);
  expect(resolveRelease(input("-05:00"), "Asia/Tokyo", previous).instant_ms).toBe(first.instant_ms! + 3600000);
});
