import type { Metadata } from "next";
import { TempoApp } from "@/components/TempoApp";

export const metadata: Metadata = {
  title: "Tempo drill",
  description: "Practice quick entries and exits on real recorded mornings, graded on waiting, riding, cutting and sitting out the chop.",
};

export default function Page() {
  return <TempoApp />;
}
