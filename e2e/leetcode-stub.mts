// A stand-in for LeetCode's public GraphQL endpoint, so no test calls leetcode.com. The app asks it
// through PREPAIR_LEETCODE_URL. Usernames in `found` exist with their solved counts, `slow_one`
// never answers (the app gives up and says LeetCode could not be reached), and any other user
// does not exist. `asked` lists every username asked for, in order.
import { createServer } from "node:http";

export interface LeetcodeStub {
  url: string;
  asked: string[];
  close(): Promise<void>;
}

const found: Record<string, { easy: number; medium: number; hard: number }> = {
  ada_l: { easy: 40, medium: 25, hard: 5 },
  pia_codes: { easy: 12, medium: 3, hard: 0 },
  pia_lee: { easy: 30, medium: 14, hard: 2 },
};

export async function startLeetcodeStub(): Promise<LeetcodeStub> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const username = String(JSON.parse(body || "{}")?.variables?.username ?? "");
      asked.push(username);
      if (username === "slow_one") return;
      const solved = found[username];
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          solved
            ? {
                data: {
                  matchedUser: {
                    submitStatsGlobal: {
                      acSubmissionNum: [
                        { difficulty: "All", count: solved.easy + solved.medium + solved.hard },
                        { difficulty: "Easy", count: solved.easy },
                        { difficulty: "Medium", count: solved.medium },
                        { difficulty: "Hard", count: solved.hard },
                      ],
                    },
                  },
                },
              }
            : { errors: [{ message: "That user does not exist." }], data: { matchedUser: null } },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("The LeetCode stub has no port");
  return {
    url: `http://127.0.0.1:${address.port}/graphql`,
    asked,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
