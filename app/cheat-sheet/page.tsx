import type { Metadata } from "next";
import { CheatSheetApp } from "@/components/CheatSheetApp";

export const metadata: Metadata = {
  title: "Half-size cheat sheet",
  description: "Shares for half, a quarter and all of your balance in TQQQ and SQQQ across a $10 price range.",
};

export default function Page() {
  return <CheatSheetApp />;
}
