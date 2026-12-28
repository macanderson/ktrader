import { StandAlone } from "@/components/shell/stand-alone"

/** Nobody has signed in yet, so there is nowhere to go and no price to show. */
export default function SignInLayout({ children }: LayoutProps<"/sign-in">) {
  return <StandAlone>{children}</StandAlone>
}
