/** Recognize only our own stable failure code, never expose arbitrary bridge data as diagnostic copy. */
export function unverifiedEngineCatalogue(reason: unknown): boolean {
  const value =
    typeof reason === "string"
      ? reason
      : reason instanceof Error
        ? reason.message
        : "";
  return value.includes("[DONUTOS_CATALOG_UNAVAILABLE]");
}
