import type { Metadata } from "next";
import "maplibre-gl/dist/maplibre-gl.css";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/noto-nastaliq-urdu/arabic-500.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Barish ka Bill · Which nala should Karachi fix first?",
  description: "Flood simulator for Karachi: real ground heights, real buildings, real nalas, rupee damage and the drain that saves the most.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
