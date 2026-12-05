import type { Metadata } from "next";
import { SlideApp } from "@/components/SlideApp";

export const metadata: Metadata = {
  title: "Slide",
  description: "A real TQQQ / SQQQ trading day, hidden: slide to reveal it a minute at a time and trade it with limit and stop orders.",
};

export default function Page() {
  return <SlideApp />;
}
