import type { Metadata } from "next";
import type { ReactNode } from "react";

// The repo's CHANGELOG.md is the one copy: GitHub shows it at the root, and this page renders it.
import Changelog from "../../../../CHANGELOG.md";

export const metadata: Metadata = { title: "Changelog" };

/** Each release repeats Added, Changed and Fixed, so those headings get no id, and "on this page" lists the releases. */
function Subheading({ children }: { children?: ReactNode }) {
  return <h3>{children}</h3>;
}

export default function ChangelogPage() {
  return <Changelog components={{ h3: Subheading }} />;
}
