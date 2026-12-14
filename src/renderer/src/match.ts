// One real recall match over IPC: start, streamed examiner text, answers, abort, and the grade.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Grade } from "../../ai-host/grade";
import type { TranscriptTurn } from "../../ai-host/types";
import type { MatchEvent } from "../../shared/ipc";

export type MatchPhase = "starting" | "examiner" | "answering" | "grading" | "graded" | "failed";

export interface RecallMatch {
  phase: MatchPhase;
  subconceptName: string | null;
  turns: TranscriptTurn[];
  /** Examiner text still streaming in. */
  streaming: string;
  answersGiven: number;
  /** Null until the first question tells the app the limit. */
  maxAnswers: number | null;
  grade: Grade | null;
  error: string | null;
  /** Epoch milliseconds the match started. */
  startedAt: number;
  submit(text: string): void;
  /** Stops the match. Events after this are ignored. */
  abort(): Promise<void>;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Starts a match on the subconcept when first mounted and follows it to its grade.
 * `onGraded` runs once, from the event, when the judge's grade arrives.
 */
export function useRecallMatch(
  subconceptId: string,
  onGraded: (grade: Grade) => void,
): RecallMatch {
  const [phase, setPhase] = useState<MatchPhase>("starting");
  const [subconceptName, setSubconceptName] = useState<string | null>(null);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [streaming, setStreaming] = useState("");
  const [answersGiven, setAnswersGiven] = useState(0);
  const [maxAnswers, setMaxAnswers] = useState<number | null>(null);
  const [grade, setGrade] = useState<Grade | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startedAt] = useState(Date.now);

  // Read by the event listener, which is registered once.
  const matchId = useRef<string | null>(null);
  // Events that arrive before startMatch resolves, keyed by match id.
  const early = useRef<{ matchId: string; event: MatchEvent }[]>([]);
  const started = useRef(false);
  const aborted = useRef(false);
  const onGradedRef = useRef(onGraded);
  onGradedRef.current = onGraded;

  const apply = useCallback((event: MatchEvent) => {
    switch (event.type) {
      case "examiner_delta":
        setStreaming((text) => text + event.text);
        break;
      case "examiner_message":
        setStreaming("");
        setTurns((t) => [...t, { role: "examiner", text: event.text }]);
        break;
      case "awaiting_answer":
        setAnswersGiven(event.answersGiven);
        setMaxAnswers(event.maxAnswers);
        setPhase("answering");
        break;
      case "grading":
        setPhase("grading");
        break;
      case "graded":
        setGrade(event.grade);
        setPhase("graded");
        onGradedRef.current(event.grade);
        break;
      case "failed":
        setError(event.message);
        setPhase("failed");
        break;
    }
  }, []);

  useEffect(
    () =>
      window.prepair.on("matchEvent", (payload) => {
        if (aborted.current) return;
        if (matchId.current === null) {
          if (started.current) early.current.push(payload);
          return;
        }
        if (payload.matchId === matchId.current) apply(payload.event);
      }),
    [apply],
  );

  useEffect(() => {
    // Strict mode mounts twice in development; a match costs quota, so start only once.
    if (started.current) return;
    started.current = true;
    window.prepair.startMatch(subconceptId).then(
      (result) => {
        if (aborted.current) {
          void window.prepair.abortMatch(result.matchId).catch(() => undefined);
          return;
        }
        matchId.current = result.matchId;
        setSubconceptName(result.subconceptName);
        setPhase((p) => (p === "starting" ? "examiner" : p));
        for (const payload of early.current) {
          if (payload.matchId === result.matchId) apply(payload.event);
        }
        early.current = [];
      },
      (e: unknown) => {
        setError(message(e));
        setPhase("failed");
      },
    );
  }, [apply, subconceptId]);

  const submit = useCallback((text: string) => {
    const id = matchId.current;
    if (!id || !text) return;
    setTurns((t) => [...t, { role: "player", text }]);
    setPhase("examiner");
    window.prepair.submitAnswer(id, text).catch((e: unknown) => {
      setError(message(e));
      setPhase("failed");
    });
  }, []);

  const abort = useCallback(async () => {
    aborted.current = true;
    const id = matchId.current;
    if (!id) return;
    // The match may already have ended on its own; there is nothing left to stop then.
    await window.prepair.abortMatch(id).catch(() => undefined);
  }, []);

  return {
    phase,
    subconceptName,
    turns,
    streaming,
    answersGiven,
    maxAnswers,
    grade,
    error,
    startedAt,
    submit,
    abort,
  };
}
