import { PlayerNotesSchema } from "../src/content/schema";

/**
 * Sample notes as a player might write them for Hash Tracking.
 * They contain two deliberate mistakes (a set for Intersection II, and "always O(1)")
 * so an examiner that reads the notes has something to probe.
 */
export const hashTrackingSampleNotes = PlayerNotesSchema.parse({
  subconceptId: "dsa.arrays.hash-tracking",
  body: `# Hash Tracking

Trigger: "have I seen this before?" -> use a set.

Contains Duplicate
- loop over nums: if n in seen return True, else seen.add(n)
- O(n) time, O(n) space
- could also sort and compare neighbours, O(n log n)

Intersection of Two Arrays
- set(nums1) & set(nums2)
- for Intersection II (keep duplicates) a set still works if I just don't dedupe the output

Set lookups are always O(1).
`,
});
