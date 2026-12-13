import { SubconceptSchema } from "../schema";

/** Arrays pattern, Hash Tracking subconcept: Contains Duplicate and Intersection of Two Arrays. */
export const hashTracking = SubconceptSchema.parse({
  id: "dsa.arrays.hash-tracking",
  track: "dsa",
  tier: "gold",
  pattern: "Arrays",
  name: "Hash Tracking",
  summary:
    "Keep the values already seen in a hash set or map, so each membership check costs O(1) on average instead of a scan.",
  problems: [
    { title: "Contains Duplicate", url: "https://leetcode.com/problems/contains-duplicate/" },
    {
      title: "Intersection of Two Arrays",
      url: "https://leetcode.com/problems/intersection-of-two-arrays/",
    },
    {
      title: "Intersection of Two Arrays II",
      url: "https://leetcode.com/problems/intersection-of-two-arrays-ii/",
    },
  ],
  rubric: {
    subskills: [
      {
        id: "trigger",
        title: "Name the trigger",
        description:
          "From a problem statement with no pattern label, recognise that it asks a repeated membership question and reach for hash tracking.",
        keyPoints: [
          'The trigger is a membership question asked again and again during a scan: "have I seen this value before?" or "does this value occur in the other collection?"',
          'Wording such as "contains duplicate", "appears in both", "unique" or "first repeated" signals it.',
          "The hash structure replaces the brute-force comparison of every pair of elements.",
        ],
        misconceptions: [
          'Treating every array problem as a hash problem, including ones whose trigger is "sorted" (two pointers, binary search) or "contiguous" (sliding window).',
          "Naming the data structure without being able to point to the phrase in the statement that calls for it.",
        ],
      },
      {
        id: "structure-choice",
        title: "Choose the structure",
        description: "Pick between a set and a dict or Counter, and say what is stored in it.",
        keyPoints: [
          "A set records presence only. It is enough when the answer depends only on whether a value was seen, as in Contains Duplicate or an intersection whose output is unique.",
          "A dict or Counter is needed when something besides presence must be recovered: how many times a value occurs (Intersection of Two Arrays II keeps duplicates) or where it occurred (an index).",
          "Keys must be hashable. In Python a list cannot be a set member or dict key; a tuple can.",
        ],
        misconceptions: [
          'Using a list as the "seen" collection, which makes every lookup a linear scan.',
          "Using a set when the output must keep duplicates, which silently drops multiplicity.",
        ],
      },
      {
        id: "complexity",
        title: "Analyse the cost",
        description:
          "State the time and space cost of hash tracking and compare it with brute force and sorting.",
        keyPoints: [
          "Hash tracking is O(n) average time (O(n + m) for two arrays) and O(n) extra space.",
          "Comparing every pair is O(n^2) time with O(1) extra space.",
          "Sorting first is O(n log n) time with little extra space. It is the better choice when memory is tight or the input is already sorted.",
          "Hash set and dict operations are O(1) on average, not in the worst case. Many collisions degrade them.",
        ],
        misconceptions: [
          "Claiming hash lookups are O(1) in the worst case.",
          "Forgetting the O(n) space the set costs, or claiming sorting is as fast as hashing.",
        ],
      },
      {
        id: "implementation",
        title: "Implement the scan",
        description:
          "Write the single pass correctly, including the order of operations, early exit, and multiplicity for intersections.",
        keyPoints: [
          "Check membership before inserting the current element. Inserting first makes every element look like a duplicate.",
          "Return as soon as the answer is known, such as at the first repeated value, instead of finishing the scan.",
          "For an intersection, build the structure from one array (the smaller one saves space) and scan the other. Remove or decrement matched entries so each value is reported the right number of times.",
          "Edge cases: empty input, a single element, all elements equal, negative numbers and zero.",
        ],
        misconceptions: [
          "Believing len(set(nums)) != len(nums) can stop early. It always processes the whole array.",
          "Reporting an intersection value twice when it occurs twice in only one of the arrays.",
        ],
      },
    ],
  },
});
