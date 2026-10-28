import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "DecodeBrain — Learn with intention",
  description: "A local-first learning companion for the Decode-AiML curriculum.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
