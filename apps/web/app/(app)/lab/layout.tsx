import { LabPlace } from "@/components/lab/place"

/** The name and the tabs stay while the pages below them change, and so does the keyboard's focus on a tab. */
export default function LabLayout({ children }: LayoutProps<"/lab">) {
  return (
    <>
      <LabPlace />
      {children}
    </>
  )
}
