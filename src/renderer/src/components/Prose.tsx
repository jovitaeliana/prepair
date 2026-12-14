/** Text with `backtick` spans drawn as code. */
export function Prose({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) =>
        i % 2 === 1 ? (
          // Segments never reorder, so the index is a stable key.
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of static text
          <code key={i}>{part}</code>
        ) : (
          part
        ),
      )}
    </>
  );
}
