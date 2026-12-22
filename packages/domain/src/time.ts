import { Temporal } from "./toml";

/** Resolve a local wall time strictly, or check the supplied offset against the zone. */
export function resolvePublicationTime(value: Temporal.PlainDateTime | Temporal.ZonedDateTime, timezone: string): number {
  const local = value instanceof Temporal.ZonedDateTime ? value.toPlainDateTime() : value;
  const fields = { timeZone: timezone, year: local.year, month: local.month, day: local.day,
    hour: local.hour, minute: local.minute, second: local.second, millisecond: local.millisecond,
    microsecond: local.microsecond, nanosecond: local.nanosecond };
  let zoned: Temporal.ZonedDateTime;
  if (value instanceof Temporal.ZonedDateTime) {
    zoned = Temporal.ZonedDateTime.from({ ...fields, offset: value.offset }, { offset: "reject" });
  } else {
    try { zoned = Temporal.ZonedDateTime.from(fields, { disambiguation: "reject" }); }
    catch (error) {
      try {
        const earlier = Temporal.ZonedDateTime.from(fields, { disambiguation: "earlier" });
        const later = Temporal.ZonedDateTime.from(fields, { disambiguation: "later" });
        if (earlier.toPlainDateTime().equals(local) && later.toPlainDateTime().equals(local) && earlier.offset !== later.offset) {
          throw new Error(`Ambiguous local datetime; specify offset ${earlier.offset} or ${later.offset}`);
        }
      } catch (detail) {
        if (detail instanceof Error && detail.message.startsWith("Ambiguous local datetime;")) throw detail;
      }
      throw error;
    }
  }
  return zoned.epochMilliseconds;
}

/** Date-only bounds exclude the entire named Show-local day. Timestamps are exclusive instants. */
export function resolveListBound(value: string, timezone: string, side: "before" | "after"): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = Temporal.PlainDate.from(value);
    const start = side === "after" ? day.add({ days: 1 }) : day;
    return start.toZonedDateTime(timezone).epochMilliseconds;
  }
  // Round up for an exclusive upper bound against integer millisecond timestamps.
  const instant = Temporal.Instant.from(value);
  return side === "after" ? instant.epochMilliseconds + 1 :
    instant.round({ smallestUnit: "millisecond", roundingMode: "ceil" }).epochMilliseconds;
}

type ReleaseInput = Pick<import("./validation").Episode, "published_at" | "timezone">;

/** Persist the TOML datetime without a bracketed zone. An offset distinguishes repeated hours. */
export function publicationText(value: ReleaseInput["published_at"]): string | null {
  if (!value) return null;
  return value instanceof Temporal.ZonedDateTime ? value.toPlainDateTime().toString() + value.offset : value.toString();
}

export function publicationValue(text: string): NonNullable<ReleaseInput["published_at"]> {
  const offset = /([+-]\d\d:\d\d)$/.exec(text);
  return offset ? Temporal.ZonedDateTime.from(text + "[" + offset[1] + "]") : Temporal.PlainDateTime.from(text);
}

/** An existing Episode owns its zone even when a subsequent edit omits it. */
export function resolveRelease(input: ReleaseInput, showZone?: string,
  previous?: ReleaseInput & { instant_ms: number | null }) {
  const timezone = input.timezone ?? previous?.timezone ?? showZone;
  if (!input.published_at || !timezone) return { timezone, instant_ms: null };
  if (previous && previous.timezone === timezone && publicationText(input.published_at) === publicationText(previous.published_at))
    return { timezone, instant_ms: previous.instant_ms };
  return { timezone, instant_ms: resolvePublicationTime(input.published_at, timezone) };
}

/** Require an explicit RSS offset. Date.parse alone normalizes bad dates or assumes the host zone. */
export function rssPublicationTime(source: string, timezone: string) {
  const parts = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?(\d{1,2})\s+([a-z]{3})\s+(\d{4})\s+(\d\d:\d\d(?::\d\d)?)\s+(GMT|UT|UTC|[+-]\d\d:?\d\d)$/i.exec(source.trim());
  if (!parts) throw Error("Missing or ambiguous RSS pubDate");
  const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(parts[2].toLowerCase()) + 1;
  const offset = /^[+-]/.test(parts[5]) ? parts[5] : "Z";
  const instant = Temporal.Instant.from(parts[3] + "-" + String(month).padStart(2,"0") + "-" + parts[1].padStart(2,"0") + "T" + parts[4] + offset);
  const zoned = instant.toZonedDateTimeISO(timezone);
  const value = publicationValue(publicationText(zoned)!);
  if (resolvePublicationTime(value, timezone) !== instant.epochMilliseconds) throw Error("Publication instant changed");
  return value;
}
