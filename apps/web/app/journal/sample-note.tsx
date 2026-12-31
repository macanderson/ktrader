/** Says that the page shows a stand-in, the way the pages under /kit do. Nothing for the real stores. */
export function SampleNote({ sample }: { sample: string | null }) {
  if (sample === null) return null
  return (
    <p
      data-sample-note
      className="mb-4 rounded-xl bg-warn-wash px-4 py-2 font-semibold md:mb-6 md:w-fit"
    >
      These records are made up for a test.
    </p>
  )
}
