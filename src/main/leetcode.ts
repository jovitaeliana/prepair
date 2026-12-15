// Asks LeetCode's public GraphQL endpoint whether a username exists and how many problems it has
// solved. Main only: the renderer's CSP allows no other host. PREPAIR_LEETCODE_URL replaces the
// endpoint, so tests answer from a local stub and never call leetcode.com.
import { z } from "zod";
import type { LeetcodeCheck } from "../shared/ipc";

const ENDPOINT = "https://leetcode.com/graphql";
/** A check that takes longer than this says LeetCode could not be reached. */
const TIMEOUT_MS = 8_000;

const QUERY = `query userSolved($username: String!) {
  matchedUser(username: $username) {
    submitStatsGlobal { acSubmissionNum { difficulty count } }
  }
}`;

const ResponseSchema = z.object({
  data: z.object({
    matchedUser: z
      .object({
        submitStatsGlobal: z.object({
          acSubmissionNum: z.array(z.object({ difficulty: z.string(), count: z.number() })),
        }),
      })
      .nullable(),
  }),
});

/** Looks the username up. Never throws: a failure of any kind is "unreachable". */
export async function checkLeetcode(username: string): Promise<LeetcodeCheck> {
  try {
    const response = await fetch(process.env.PREPAIR_LEETCODE_URL || ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Referer: "https://leetcode.com" },
      body: JSON.stringify({ query: QUERY, variables: { username } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { state: "unreachable" };
    const { matchedUser } = ResponseSchema.parse(await response.json()).data;
    if (!matchedUser) return { state: "not-found" };
    const count = (difficulty: string) =>
      matchedUser.submitStatsGlobal.acSubmissionNum.find((s) => s.difficulty === difficulty)
        ?.count ?? 0;
    return {
      state: "found",
      solved: {
        all: count("All"),
        easy: count("Easy"),
        medium: count("Medium"),
        hard: count("Hard"),
      },
    };
  } catch {
    return { state: "unreachable" };
  }
}
