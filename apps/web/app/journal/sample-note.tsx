/** Says that the page shows a stand-in, the way the pages under /kit do. Nothing for the real stores. */
export function SampleNote({ sample }: { sample: string | null }) {
  if (sample === null) return null
  return (
    <p className="mb-6 rounded-xl bg-warn-wash px-4 py-3 md:w-fit">
      <strong className="font-semibold">
        These records are made up for a test.
      </strong>{" "}
      No number on this page came from a market.
    </p>
  )
}
