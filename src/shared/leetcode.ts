/**
 * What a LeetCode username may be: letters, digits, "_", "-" and ".", up to 40 characters.
 * Checked by main before saving and by the server (convex/players.ts) before storing.
 */
export const LEETCODE_USERNAME = /^[A-Za-z0-9_.-]{1,40}$/;
