import { objectRefSchema, showIdPattern, type ObjectRef } from "@castloop/domain";
import { IdentityConflict } from "./storage";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function validRequest(showId: string, operationId: string, refs: ObjectRef[]): void {
  if (!showIdPattern.test(showId) || !uuid.test(operationId) || !Array.isArray(refs) || refs.length > 100 || !refs.length) throw new IdentityConflict("Invalid cleanup request");
  const keys = new Set<string>();
  for (const ref of refs) {
    if (!objectRefSchema.safeParse(ref).success || keys.has(ref.key)) throw new IdentityConflict("Invalid or duplicate cleanup object");
    keys.add(ref.key);
  }
}
